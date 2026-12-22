// The store on disk: tokens in the config folder, readable by the user
// alone; a folder's binding and state in its `.kushi/local/`.
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { localStateText, parseLocalSyncState } from "@kushi/core/sync/local-state.ts";
import { NO_REPORT_STATE } from "@kushi/core/sync/reports.ts";
import { nodeStore } from "./store.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const tempDir = async () => {
  const root = await mkdtemp(join(tmpdir(), "kushi-store-"));
  roots.push(root);
  return root;
};

test("tokens live in the config folder, readable by the user alone, and go on deleting", async () => {
  const configDir = await tempDir();
  const store = nodeStore(configDir);

  await store.saveTokens("https://kushi.example.com", { accessToken: "token-1" });
  const files = (await readdir(configDir, { recursive: true, withFileTypes: true })).filter(
    (entry) => entry.isFile(),
  );
  const [file] = files;
  const mode = file === undefined ? 0 : (await stat(join(file.parentPath, file.name))).mode & 0o777;
  const loaded = await store.loadTokens("https://kushi.example.com");
  await store.deleteTokens("https://kushi.example.com");
  const left = (await readdir(configDir, { recursive: true, withFileTypes: true })).filter(
    (entry) => entry.isFile(),
  );

  expect(files).toHaveLength(1);
  // Windows has no such modes; the folder's own permissions protect the file there.
  expect(mode).toBe(process.platform === "win32" ? mode : 0o600);
  expect(loaded).toEqual({ _tag: "Ok", value: { accessToken: "token-1" } });
  expect(left).toEqual([]);
});

test("a folder's binding goes in its .kushi/local, without any token", async () => {
  const folder = await tempDir();
  const store = nodeStore(await tempDir());

  await store.saveBinding(folder, { server: "https://kushi.example.com", vault: "vault-1" });

  const binding = await readFile(join(folder, ".kushi", "local", "binding.json"), "utf8");
  expect(JSON.parse(binding)).toEqual({ server: "https://kushi.example.com", vault: "vault-1" });
  expect(await store.loadBinding(folder)).toEqual({
    _tag: "Ok",
    value: { server: "https://kushi.example.com", vault: "vault-1" },
  });
});

test("a folder's binding and state are in the Local Copy's format, which the app reads too", async () => {
  const folder = await tempDir();
  const store = nodeStore(await tempDir());

  await store.saveBinding(folder, { server: "https://kushi.example.com", vault: "vault-1" });
  await store.saveState(folder, {
    cursor: "c-42",
    base: { files: { "a.md": "aaa" }, folders: [] },
    skipped: [],
    reports: NO_REPORT_STATE,
    unsentConflictCopies: {},
    modifiedAt: { "a.md": 1_000 },
  });

  const local = join(folder, ".kushi", "local");
  expect(await readFile(join(local, "binding.json"), "utf8")).toBe(
    localStateText({ server: "https://kushi.example.com", vault: "vault-1" }),
  );
  expect(
    parseLocalSyncState(JSON.parse(await readFile(join(local, "state.json"), "utf8"))),
  ).toEqual({
    cursor: "c-42",
    base: { files: { "a.md": "aaa" }, folders: [] },
    skipped: [],
    reports: NO_REPORT_STATE,
    unsentConflictCopies: {},
    modifiedAt: { "a.md": 1_000 },
  });
});
