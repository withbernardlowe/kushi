// The MCP tools for vaults and notes: list, read, and change notes with the
// same conditional writes as the sync protocol, and append (追加) to a section
// by the same rules as the API's append.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { isNote, type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import type { ErrorBody } from "@kushi/core/sync/http-server-vault.ts";
import { type Ability, actorOf, reachableVaults } from "../access/access.ts";
import { parseAppendRequest } from "../api/append.ts";
import { failure, type McpGrant, openVault, success, type VaultStub } from "./grant.ts";

export const VAULT_ID = z.string().describe("The vault's ID, from list_vaults.");
export const PATH = z.string().describe('The path in the vault, e.g. "projects/kushi.md".');

const invalidPath = (raw: string): CallToolResult =>
  failure({ error: "invalid_path" }, `"${raw}" is not a path in a vault.`);

/** What a vault refused, for the file at `path`, as a tool's answer. */
export const refusal = (error: ErrorBody, path: string): CallToolResult => {
  const messages: Record<ErrorBody["error"], string> = {
    not_found: `There is no "${path}".`,
    not_in_trash:
      "That file is not in the trash: it was put back, or deleted for good after 30 days.",
    already_exists: `"${path}" already exists.`,
    version_conflict:
      `"${path}" changed since you read it; it is at version ${error.current ?? "?"} now. ` +
      "Read it again and redo your change.",
    // Only the sync API's thumbnails and its unknown routes answer these.
    no_such_route: "The vault refused.",
    no_thumbnail: `"${path}" has no thumbnail.`,
    folder_not_empty: `The folder "${path}" is not empty.`,
    forbidden: "The vault refused.",
    incompatible_api_version: "The vault refused.",
    cursor_expired: "The vault no longer knows that point in its changes.",
    too_large: `"${path}" is larger than the vault takes (${error.limit ?? "?"} bytes).`,
    hash_mismatch: `The content of "${path}" does not match its hash.`,
  };
  return failure(error, messages[error.error]);
};

const CONTENT = z.string().describe("The note's whole text.");
export const VERSION = z.string().describe("The version you read the note at.");

/** Runs `run` on the note at `raw` in vault `id`, when it is a path and the grant allows `need`. */
export const atNote = async (
  grant: McpGrant,
  id: string,
  raw: string,
  need: Ability,
  run: (vault: VaultStub, path: NotePath) => Promise<CallToolResult>,
): Promise<CallToolResult> => {
  const path = parseNotePath(raw);
  if (path._tag === "Err") return invalidPath(raw);
  const opened = await openVault(grant, id, need);
  return "refusal" in opened ? opened.refusal : run(opened.vault, path.value);
};

export const registerNoteTools = (server: McpServer, grant: McpGrant): void => {
  server.registerTool(
    "list_vaults",
    {
      description: "Lists the vaults you may use, with their IDs and names.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => success({ vaults: await reachableVaults(grant.env, grant.credential) }),
  );

  server.registerTool(
    "list_notes",
    {
      description:
        "Lists the files and folders in a vault, each file with its version. " +
        'With `prefix` (e.g. "projects/"), only the paths that start with it.',
      inputSchema: z.object({
        vault: VAULT_ID,
        prefix: z.string().optional().describe("Only paths that start with this."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, prefix = "" }) => {
      const opened = await openVault(grant, id, "read");
      if ("refusal" in opened) return opened.refusal;
      const { entries } = await opened.vault.list();
      return success({
        entries: entries
          .filter((entry) => entry.path.startsWith(prefix))
          .map((entry) =>
            entry.kind === "file"
              ? { kind: entry.kind, path: entry.path, version: entry.version }
              : { kind: entry.kind, path: entry.path },
          ),
      });
    },
  );

  server.registerTool(
    "read_note",
    {
      description:
        "Reads a note's (`.md`) text and its version; read any other file with read_file. Pass the version to write_note or " +
        "delete_note, so they change the note only if nobody else did meanwhile.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, path: raw }) =>
      atNote(grant, id, raw, "read", async (vault, path) => {
        if (!isNote(path)) {
          return failure(
            { error: "not_a_note" },
            `"${raw}" is not a note (\`.md\`); read it with read_file.`,
          );
        }
        const read = await vault.read(path);
        if (read._tag === "Err") return refusal(read.error, raw);
        // A .md file not in UTF-8 is an attachment, with no text.
        const text = read.value.text;
        if (text === null) {
          return failure({ error: "not_text" }, `"${raw}" is not UTF-8 text.`);
        }
        return success({ path: raw, content: text, version: read.value.version });
      }),
  );

  server.registerTool(
    "write_note",
    {
      description:
        "Replaces a note's text, only if it is still at `version` (from read_note or " +
        "list_notes). If someone changed it meanwhile, nothing is written: read it again.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH, content: CONTENT, version: VERSION }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ vault: id, path: raw, content, version }) =>
      atNote(grant, id, raw, "write", async (vault, path) => {
        const written = await vault.write(
          path,
          encodeUtf8(content),
          version,
          actorOf(grant.credential),
        );
        return written._tag === "Ok"
          ? success({ version: written.value.version })
          : refusal(written.error, raw);
      }),
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Creates a note, and any folders on its path. Refused if something is " +
        "already at `path`: read it and use write_note instead.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH, content: CONTENT }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ vault: id, path: raw, content }) =>
      atNote(grant, id, raw, "write", async (vault, path) => {
        const created = await vault.create(path, encodeUtf8(content), actorOf(grant.credential));
        return created._tag === "Ok"
          ? success({ version: created.value.version })
          : refusal(created.error, raw);
      }),
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Deletes a note, only if it is still at `version` (from read_note or list_notes).",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH, version: VERSION }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ vault: id, path: raw, version }) =>
      atNote(grant, id, raw, "write", async (vault, path) => {
        const deleted = await vault.deleteFile(path, version, actorOf(grant.credential));
        return deleted._tag === "Ok" ? success({}) : refusal(deleted.error, raw);
      }),
  );

  server.registerTool(
    "append_note",
    {
      description:
        "Appends text to the end of a section of a note: after the last line under " +
        '`heading` (e.g. "# records"), before the next heading of the same or a higher ' +
        "level. Adds the heading at the end of the note when it has none, and creates " +
        "the note when there is none. Without `heading`, appends to the end of the note. " +
        "Needs no version. With `idempotency_key`, sending the same append again " +
        "answers as the first time without appending twice.",
      inputSchema: z.object({
        vault: VAULT_ID,
        path: PATH,
        heading: z
          .string()
          .optional()
          .describe('The section\'s heading as written in Markdown, e.g. "# records".'),
        text: z.string().describe("The text to append, as is; one line or more."),
        idempotency_key: z
          .string()
          .optional()
          .describe("A key unique to this append, so that sending it again is safe."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ vault: id, path: raw, heading, text, idempotency_key: key }) => {
      const append = parseAppendRequest({ heading, text }, key ?? null);
      if (append._tag === "Err") {
        return failure({ error: "invalid_request" }, append.error.message);
      }
      const asked = append.value;
      return atNote(grant, id, raw, "append", async (vault, path) => {
        if (!isNote(path)) {
          return failure({ error: "invalid_request" }, "Only a note (`.md`) is appended to.");
        }
        const outcome = await vault.append(
          path,
          asked.heading,
          asked.text,
          actorOf(grant.credential),
          asked.idempotencyKey,
        );
        return outcome._tag === "Ok" ? success(outcome.value) : refusal(outcome.error, raw);
      });
    },
  );
};
