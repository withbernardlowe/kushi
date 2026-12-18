// The MCP tools for moving files, a note's history (歷史版本) and the trash
// (垃圾桶): an agent that renamed something leaves no broken links, and one
// that broke a note can see what it was and put it back.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { isWithin, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { actorOf, namedVersions } from "../access/access.ts";
import { failure, type McpGrant, openVault, success } from "./grant.ts";
import { atNote, PATH, refusal, VAULT_ID, VERSION } from "./notes.ts";

const VERSION_ID = z.string().describe("The version's ID, from note_history.");

/** A time the server keeps in milliseconds, as an agent reads it. */
const iso = (ms: number): string => new Date(ms).toISOString();

export const registerHistoryTools = (server: McpServer, grant: McpGrant): void => {
  const device = actorOf(grant.credential);

  server.registerTool(
    "move",
    {
      description:
        "Renames or moves a note, an attachment or a folder with everything in it. " +
        "The server rewrites every link the move changes, in every note, in the " +
        "same step, so no link breaks. Gives the notes whose links it rewrote.",
      inputSchema: z.object({
        vault: VAULT_ID,
        from: z.string().describe("The path now."),
        to: z.string().describe("The new path. Missing folders on it are created."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ vault: id, from: rawFrom, to: rawTo }) => {
      const from = parseNotePath(rawFrom);
      const to = parseNotePath(rawTo);
      if (from._tag === "Err" || to._tag === "Err") {
        const raw = from._tag === "Err" ? rawFrom : rawTo;
        return failure({ error: "invalid_path" }, `"${raw}" is not a path in a vault.`);
      }
      if (to.value !== from.value && isWithin(to.value, from.value)) {
        return failure({ error: "invalid_path" }, `"${rawFrom}" cannot move inside itself.`);
      }
      const opened = await openVault(grant, id, "write");
      if ("refusal" in opened) return opened.refusal;
      const moved = await opened.vault.move(from.value, to.value, { links: "rewrite" }, device);
      if (moved._tag === "Err") return refusal(moved.error, moved.error.path ?? rawFrom);
      return success({ rewritten: moved.value.rewritten.map((note) => note.path) });
    },
  );

  server.registerTool(
    "note_history",
    {
      description:
        "Lists the saved versions of a note (or an attachment), newest first; the " +
        "newest is its current content. Writes from one client within ten minutes " +
        "share a version. Read one with read_note_version.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, path: raw }) =>
      atNote(grant, id, raw, "read", async (vault, path) => {
        const history = await vault.history(path);
        if (history._tag === "Err") return refusal(history.error, raw);
        const versions = await namedVersions(grant.env, grant.credential.accountId, history.value);
        return success({
          versions: versions.map((version) => ({ ...version, savedAt: iso(version.savedAt) })),
        });
      }),
  );

  server.registerTool(
    "read_note_version",
    {
      description: "Reads the text of one version of a note, from note_history.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH, id: VERSION_ID }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, path: raw, id: versionId }) =>
      atNote(grant, id, raw, "read", async (vault, path) => {
        const read = await vault.readVersion(path, versionId);
        if (read._tag === "Err") return refusal(read.error, raw);
        const text = decodeUtf8(read.value.content);
        if (text._tag === "Err") {
          return failure({ error: "not_text" }, `That version of "${raw}" is not UTF-8 text.`);
        }
        return success({ path: raw, id: versionId, content: text.value });
      }),
  );

  server.registerTool(
    "restore_note_version",
    {
      description:
        "Puts an older version of a note back as its text, only if the note is still " +
        "at `version` (from read_note). The text it replaces stays in the history.",
      inputSchema: z.object({ vault: VAULT_ID, path: PATH, id: VERSION_ID, version: VERSION }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ vault: id, path: raw, id: versionId, version }) =>
      atNote(grant, id, raw, "write", async (vault, path) => {
        const restored = await vault.restoreVersion(path, versionId, version, device);
        return restored._tag === "Ok"
          ? success({ version: restored.value.version })
          : refusal(restored.error, raw);
      }),
  );

  server.registerTool(
    "list_trash",
    {
      description:
        "Lists the deleted files still in the trash, the most recently deleted " +
        "first. Deleted files stay 30 days; put one back with restore_from_trash.",
      inputSchema: z.object({ vault: VAULT_ID }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id }) => {
      const opened = await openVault(grant, id, "read");
      if ("refusal" in opened) return opened.refusal;
      const files = await opened.vault.trash();
      return success({
        files: files.map((file) => ({
          id: file.id,
          path: file.path,
          deletedAt: iso(file.deletedAt),
        })),
      });
    },
  );

  server.registerTool(
    "restore_from_trash",
    {
      description:
        "Puts a deleted file back where it was, from list_trash. Refused if " +
        "something is at that path now.",
      inputSchema: z.object({
        vault: VAULT_ID,
        id: z.string().describe("The file's ID in the trash, from list_trash."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ vault: id, id: trashedId }) => {
      const opened = await openVault(grant, id, "write");
      if ("refusal" in opened) return opened.refusal;
      const restored = await opened.vault.restoreTrashed(trashedId, device);
      if (restored._tag === "Err") {
        return refusal(restored.error, restored.error.path ?? trashedId);
      }
      return success({ path: restored.value.path, version: restored.value.version });
    },
  );
};
