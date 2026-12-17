// `node scripts/bench/vault-listing.ts <vault-dir> --work <dir> [--runs 5]`:
// measures how long it takes to learn what a vault holds (issue #68), with
// Node's `fs` and with File System Access in Chromium.
//
// File System Access runs against a copy of the vault in the origin private
// file system (OPFS): Playwright cannot pick a folder on disk, since it
// intercepts `showDirectoryPicker()`. The copy keeps every folder and file,
// with the notes' contents; other files are left empty, since only notes are
// read. `--work` holds the browser profile with that copy; delete it after.
//
// "Cold" is the first run of an operation in a new process (a new browser for
// File System Access); the operating system's file cache is not dropped.
// "Warm" is the same operation again in that process.
//
// Prints counts and timings only, never a name from the vault, so the output
// can be shared.
import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const OPERATIONS = [
  "treeAll",
  "treeNoDots",
  "treeParallel",
  "oneLevel",
  "readNotes",
  "readNotesParallel",
] as const;

/** How many notes the parallel read keeps in flight. */
const READ_CONCURRENCY = 16;
type Operation = (typeof OPERATIONS)[number];

type Timing = { readonly ms: number; readonly count: number };
type ColdWarm = { readonly cold: Timing; readonly warm: Timing };

const isDot = (name: string): boolean => name.startsWith(".");
const isNote = (name: string): boolean => name.toLowerCase().endsWith(".md");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asTiming = (value: unknown): Timing => {
  if (isRecord(value) && typeof value["ms"] === "number" && typeof value["count"] === "number") {
    return { ms: value["ms"], count: value["count"] };
  }
  throw new Error(`not a timing: ${JSON.stringify(value)}`);
};

const asColdWarm = (value: unknown): ColdWarm => {
  if (!isRecord(value)) throw new Error(`not a cold/warm pair: ${JSON.stringify(value)}`);
  return { cold: asTiming(value["cold"]), warm: asTiming(value["warm"]) };
};

// --- Node `fs` --------------------------------------------------------------

type NodeEntry = {
  readonly kind: "folder" | "file";
  readonly name: string;
  readonly path: string;
  readonly children?: readonly NodeEntry[];
};

/** Walks the tree one folder at a time, as the File System Access adapter does. */
const nodeWalk = async (
  dir: string,
  path: string | undefined,
  skipDots: boolean,
): Promise<NodeEntry[]> => {
  const entries: NodeEntry[] = [];
  for (const dirent of await readdir(dir, { withFileTypes: true })) {
    if (skipDots && isDot(dirent.name)) continue;
    const entryPath = path === undefined ? dirent.name : `${path}/${dirent.name}`;
    if (dirent.isDirectory()) {
      const children = await nodeWalk(join(dir, dirent.name), entryPath, skipDots);
      entries.push({ kind: "folder", name: dirent.name, path: entryPath, children });
    } else {
      entries.push({ kind: "file", name: dirent.name, path: entryPath });
    }
  }
  return entries;
};

/** Like `nodeWalk` without dot entries, but walks a folder's subfolders at the same time. */
const nodeWalkParallel = async (dir: string, path: string | undefined): Promise<NodeEntry[]> => {
  const dirents = (await readdir(dir, { withFileTypes: true })).filter(
    (dirent) => !isDot(dirent.name),
  );
  return Promise.all(
    dirents.map(async (dirent): Promise<NodeEntry> => {
      const entryPath = path === undefined ? dirent.name : `${path}/${dirent.name}`;
      return dirent.isDirectory()
        ? {
            kind: "folder",
            name: dirent.name,
            path: entryPath,
            children: await nodeWalkParallel(join(dir, dirent.name), entryPath),
          }
        : { kind: "file", name: dirent.name, path: entryPath };
    }),
  );
};

/** Runs `task` on every item, at most `limit` at a time. */
const pool = async <T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<number>,
): Promise<number> => {
  let next = 0;
  let total = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++];
      if (item === undefined) continue;
      const result = await task(item);
      total += result;
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return total;
};

const countEntries = (entries: readonly NodeEntry[]): number =>
  entries.reduce((sum, entry) => sum + 1 + countEntries(entry.children ?? []), 0);

const notePaths = (entries: readonly NodeEntry[]): string[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder"
      ? notePaths(entry.children ?? [])
      : isNote(entry.name)
        ? [entry.path]
        : [],
  );

const nodeOperation = async (vault: string, operation: Operation): Promise<Timing> => {
  if (operation === "treeAll" || operation === "treeNoDots") {
    const start = performance.now();
    const tree = await nodeWalk(vault, undefined, operation === "treeNoDots");
    return { ms: performance.now() - start, count: countEntries(tree) };
  }
  if (operation === "treeParallel") {
    const start = performance.now();
    const tree = await nodeWalkParallel(vault, undefined);
    return { ms: performance.now() - start, count: countEntries(tree) };
  }
  if (operation === "oneLevel") {
    const start = performance.now();
    const names = (await readdir(vault)).filter((name) => !isDot(name));
    return { ms: performance.now() - start, count: names.length };
  }
  // readNotes and readNotesParallel. The listing is not timed: this is the
  // cost of reading, on top of a listing.
  const paths = notePaths(await nodeWalk(vault, undefined, true));
  const read = async (path: string): Promise<number> =>
    (await readFile(join(vault, path), "utf8")).length;
  if (operation === "readNotesParallel") {
    const start = performance.now();
    const chars = await pool(paths, READ_CONCURRENCY, read);
    return { ms: performance.now() - start, count: chars };
  }
  const start = performance.now();
  let chars = 0;
  for (const path of paths) chars += (await readFile(join(vault, path), "utf8")).length;
  return { ms: performance.now() - start, count: chars };
};

/** Runs one operation twice in a new Node process. */
const nodeColdWarm = (vault: string, operation: Operation): ColdWarm => {
  const output = execFileSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--node-op", operation, vault],
    { encoding: "utf8" },
  );
  return asColdWarm(JSON.parse(output));
};

// --- Vault statistics ---------------------------------------------------------

type FileInfo = { readonly path: string; readonly size: number; readonly depth: number };

const allFiles = async (
  vault: string,
): Promise<{ files: FileInfo[]; folders: { readonly path: string; readonly depth: number }[] }> => {
  const files: FileInfo[] = [];
  const folders: { path: string; depth: number }[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    for (const dirent of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, dirent.name);
      const path = relative(vault, full).split(sep).join("/");
      if (dirent.isDirectory()) {
        folders.push({ path, depth });
        await visit(full, depth + 1);
      } else {
        files.push({ path, size: (await stat(full)).size, depth });
      }
    }
  };
  await visit(vault, 1);
  return { files, folders };
};

const underDot = (path: string): boolean => path.split("/").some(isDot);

const MB = 1024 * 1024;
const mb = (bytes: number): number => Math.round((bytes / MB) * 10) / 10;

const vaultStats = async (vault: string) => {
  const { files, folders } = await allFiles(vault);
  const visibleFiles = files.filter((file) => !underDot(file.path));
  const visibleFolders = folders.filter((folder) => !underDot(folder.path));
  const notes = visibleFiles.filter((file) => isNote(file.path));
  const byExtension = new Map<string, { count: number; bytes: number }>();
  for (const file of visibleFiles) {
    const extension = extname(file.path).toLowerCase() || "(none)";
    const sum = byExtension.get(extension) ?? { count: 0, bytes: 0 };
    byExtension.set(extension, { count: sum.count + 1, bytes: sum.bytes + file.size });
  }
  const topLevelDots = new Map<string, { files: number; bytes: number }>();
  for (const file of files) {
    const top = file.path.split("/")[0] ?? "";
    if (!isDot(top)) continue;
    const sum = topLevelDots.get(top) ?? { files: 0, bytes: 0 };
    topLevelDots.set(top, { files: sum.files + 1, bytes: sum.bytes + file.size });
  }
  const noteSizes = notes.map((note) => note.size).toSorted((a, b) => a - b);
  const perFolder = new Map<string, number>();
  for (const entry of [...visibleFiles, ...visibleFolders]) {
    const parent = entry.path.split("/").slice(0, -1).join("/");
    perFolder.set(parent, (perFolder.get(parent) ?? 0) + 1);
  }
  const folderSizes = [...perFolder.values()].toSorted((a, b) => a - b);
  return {
    files: visibleFiles.length,
    folders: visibleFolders.length,
    maxDepth: Math.max(...visibleFiles.map((file) => file.depth)),
    totalMB: mb(visibleFiles.reduce((sum, file) => sum + file.size, 0)),
    notes: notes.length,
    notesMB: mb(notes.reduce((sum, note) => sum + note.size, 0)),
    noteBytes: {
      median: noteSizes[Math.floor(noteSizes.length / 2)] ?? 0,
      p95: noteSizes[Math.floor(noteSizes.length * 0.95)] ?? 0,
      max: noteSizes.at(-1) ?? 0,
    },
    entriesPerFolder: {
      median: folderSizes[Math.floor(folderSizes.length / 2)] ?? 0,
      max: folderSizes.at(-1) ?? 0,
    },
    topLevelEntries: perFolder.get("") ?? 0,
    byExtension: Object.fromEntries(
      [...byExtension]
        .toSorted(([, a], [, b]) => b.count - a.count)
        .map(([extension, sum]) => [extension, { count: sum.count, MB: mb(sum.bytes) }]),
    ),
    dotEntries: Object.fromEntries(
      [...topLevelDots].map(([name, sum]) => [name, { files: sum.files, MB: mb(sum.bytes) }]),
    ),
    dotFiles: files.length - visibleFiles.length,
    dotFolders: folders.length - visibleFolders.length,
  };
};

// --- File System Access in Chromium (OPFS) -------------------------------------

const ORIGIN = "https://kushi.test";

// Runs in the page. Plain JavaScript, so it needs no DOM types here.
// `listFolder` copies the File System Access adapter's walk
// (apps/web/src/adapters/file-system-vault.ts), with dot entries kept or skipped.
const PAGE_SCRIPT = `
const vaultRoot = async () =>
  (await navigator.storage.getDirectory()).getDirectoryHandle("vault", { create: true });
const isDot = (name) => name.startsWith(".");
const childPath = (path, name) => (path === undefined ? name : path + "/" + name);

async function* listFolder(folder, path, skipDots) {
  for await (const handle of folder.values()) {
    if (skipDots && isDot(handle.name)) continue;
    const entryPath = childPath(path, handle.name);
    if (handle.kind === "directory") {
      const children = [];
      for await (const child of listFolder(handle, entryPath, skipDots)) children.push(child);
      yield { kind: "folder", name: handle.name, path: entryPath, children };
    } else {
      yield { kind: "file", name: handle.name, path: entryPath, handle };
    }
  }
}
const collect = async (root, skipDots) => {
  const entries = [];
  for await (const entry of listFolder(root, undefined, skipDots)) entries.push(entry);
  return entries;
};
const collectParallel = async (folder, path) => {
  const handles = [];
  for await (const handle of folder.values()) if (!isDot(handle.name)) handles.push(handle);
  return Promise.all(
    handles.map(async (handle) => {
      const entryPath = childPath(path, handle.name);
      return handle.kind === "directory"
        ? { kind: "folder", name: handle.name, path: entryPath, children: await collectParallel(handle, entryPath) }
        : { kind: "file", name: handle.name, path: entryPath, handle };
    }),
  );
};
const pool = async (items, limit, task) => {
  let next = 0;
  let total = 0;
  const worker = async () => {
    while (next < items.length) {
      const result = await task(items[next++]);
      total += result;
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return total;
};
const count = (entries) => entries.reduce((n, e) => n + 1 + count(e.children ?? []), 0);
const notes = (entries) =>
  entries.flatMap((e) =>
    e.kind === "folder" ? notes(e.children) : e.name.toLowerCase().endsWith(".md") ? [e.handle] : [],
  );

window.bench = {
  async seed() {
    const manifest = await (await fetch("/manifest")).json();
    const root = await vaultRoot();
    const folders = new Map([["", root]]);
    for (const [index, entry] of manifest.entries()) {
      const slash = entry.path.lastIndexOf("/");
      const parent = folders.get(slash === -1 ? "" : entry.path.slice(0, slash));
      const name = entry.path.slice(slash + 1);
      if (entry.kind === "folder") {
        folders.set(entry.path, await parent.getDirectoryHandle(name, { create: true }));
      } else {
        const file = await parent.getFileHandle(name, { create: true });
        const writable = await file.createWritable();
        if (entry.note) await writable.write(await (await fetch("/f/" + index)).arrayBuffer());
        await writable.close();
      }
    }
    return { ms: 0, count: manifest.length };
  },
  async run(operation) {
    const root = await vaultRoot();
    if (operation === "treeAll" || operation === "treeNoDots") {
      const start = performance.now();
      const tree = await collect(root, operation === "treeNoDots");
      return { ms: performance.now() - start, count: count(tree) };
    }
    if (operation === "treeParallel") {
      const start = performance.now();
      const tree = await collectParallel(root, undefined);
      return { ms: performance.now() - start, count: count(tree) };
    }
    if (operation === "oneLevel") {
      const start = performance.now();
      const names = [];
      for await (const handle of root.values()) if (!isDot(handle.name)) names.push(handle.name);
      return { ms: performance.now() - start, count: names.length };
    }
    const handles = notes(await collect(root, true));
    const read = async (handle) => (await (await handle.getFile()).text()).length;
    if (operation === "readNotesParallel") {
      const start = performance.now();
      const chars = await pool(handles, ${READ_CONCURRENCY}, read);
      return { ms: performance.now() - start, count: chars };
    }
    const start = performance.now();
    let chars = 0;
    for (const handle of handles) chars += (await (await handle.getFile()).text()).length;
    return { ms: performance.now() - start, count: chars };
  },
};
`;

type ManifestEntry = {
  readonly kind: "folder" | "file";
  readonly path: string;
  readonly note: boolean;
};

/** Every folder before what it holds, so the page can create them in order. */
const manifest = async (vault: string): Promise<ManifestEntry[]> => {
  const { files, folders } = await allFiles(vault);
  return [
    ...folders
      .toSorted((a, b) => a.depth - b.depth)
      .map((folder): ManifestEntry => ({ kind: "folder", path: folder.path, note: false })),
    ...files.map((file): ManifestEntry => ({
      kind: "file",
      path: file.path,
      note: isNote(file.path),
    })),
  ];
};

const withPage = async <T>(
  profile: string,
  entries: readonly ManifestEntry[],
  vault: string,
  use: (call: (expression: string) => Promise<unknown>) => Promise<T>,
): Promise<T> => {
  const context = await chromium.launchPersistentContext(profile, { headless: true });
  try {
    await context.route(`${ORIGIN}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") {
        await route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta charset="utf-8"><script>${PAGE_SCRIPT}</script>`,
        });
      } else if (path === "/manifest") {
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(entries) });
      } else if (path.startsWith("/f/")) {
        const entry = entries[Number(path.slice(3))];
        if (entry === undefined) throw new Error(`no entry for ${path}`);
        await route.fulfill({ body: await readFile(join(vault, entry.path)) });
      } else {
        await route.fulfill({ status: 404 });
      }
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${ORIGIN}/`);
    return await use(async (expression): Promise<unknown> => page.evaluate(expression));
  } finally {
    await context.close();
  }
};

/** Runs one operation twice in a new browser. */
const browserColdWarm = async (
  profile: string,
  vault: string,
  operation: Operation,
): Promise<ColdWarm> =>
  withPage(profile, [], vault, async (call) => ({
    cold: asTiming(await call(`bench.run(${JSON.stringify(operation)})`)),
    warm: asTiming(await call(`bench.run(${JSON.stringify(operation)})`)),
  }));

// --- Summary ----------------------------------------------------------------

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return Math.round(value * 10) / 10;
};

const summarize = (runs: readonly ColdWarm[]) => ({
  coldMs: median(runs.map((run) => run.cold.ms)),
  warmMs: median(runs.map((run) => run.warm.ms)),
  coldRangeMs: [
    Math.round(Math.min(...runs.map((run) => run.cold.ms))),
    Math.round(Math.max(...runs.map((run) => run.cold.ms))),
  ],
  count: runs[0]?.cold.count ?? 0,
});

const main = async (): Promise<void> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      runs: { type: "string", default: "5" },
      work: { type: "string" },
      "node-op": { type: "string" },
      // Keep the OPFS copy that an earlier run left in --work.
      reuse: { type: "boolean", default: false },
    },
  });
  const vault = positionals[0];
  if (vault === undefined) throw new Error("usage: vault-listing.ts <vault-dir> --work <dir>");

  const nodeOp = values["node-op"];
  if (nodeOp !== undefined) {
    const operation = OPERATIONS.find((name) => name === nodeOp);
    if (operation === undefined) throw new Error(`unknown operation ${nodeOp}`);
    const cold = await nodeOperation(vault, operation);
    const warm = await nodeOperation(vault, operation);
    process.stdout.write(JSON.stringify({ cold, warm }));
    return;
  }

  const work = values.work;
  if (work === undefined) throw new Error("--work <dir> is required: it holds the browser profile");
  const runs = Number(values.runs);
  const profile = join(work, "profile");

  console.error("vault statistics…");
  const stats = await vaultStats(vault);

  const node: Record<string, unknown> = {};
  for (const operation of OPERATIONS) {
    console.error(`node ${operation}…`);
    node[operation] = summarize(Array.from({ length: runs }, () => nodeColdWarm(vault, operation)));
  }

  console.error("copying the vault into OPFS…");
  const entries = await manifest(vault);
  const seedStart = performance.now();
  if (!values.reuse) {
    await withPage(profile, entries, vault, async (call) => asTiming(await call("bench.seed()")));
  }
  const seedMs = values.reuse ? undefined : Math.round(performance.now() - seedStart);

  const browser: Record<string, unknown> = {};
  for (const operation of OPERATIONS) {
    console.error(`browser ${operation}…`);
    const results: ColdWarm[] = [];
    for (let run = 0; run < runs; run++) {
      results.push(await browserColdWarm(profile, vault, operation));
    }
    browser[operation] = summarize(results);
  }

  console.log(
    JSON.stringify(
      {
        environment: {
          platform: process.platform,
          node: process.version,
          chromium: chromium.executablePath().split(sep).slice(-3, -1).join("/"),
          runs,
          seedMs,
        },
        stats,
        node,
        browser,
      },
      undefined,
      2,
    ),
  );
};

await main();
