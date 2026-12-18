/**
 * Importing (匯入) into the open vault what was dropped on the file tree:
 * read the drop, show what it would do, then copy it in, once. The plan and
 * the writing come from @kushi/core, so a Kushi server's vault can run the
 * same flow with its own writer (several files at a time, with progress).
 */
import {
  type EntryKind,
  filesToCompare,
  type ImportInput,
  type ImportOutcome,
  type ImportPlan,
  planImport,
  runImport,
} from "@kushi/core/core/import/index.ts";
import {
  isNote,
  nameOf,
  type NotePath,
  parseNotePath,
  type Vault,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, err, fromPromise, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  DEFAULT_IGNORE_TEXT,
  type ExcludedPaths,
  IGNORE_FILE_PATH,
  parseExcludedPaths,
} from "@kushi/core/sync/excluded-paths.ts";
import {
  type Dropped,
  type DroppedEntry,
  type DropReadFailed,
  readDropped,
} from "../../adapters/dropped-entries.ts";
import { remoteOf } from "../../adapters/remote-vault.ts";
import { sha256Hex } from "../../adapters/sha256.ts";
import type { Notice } from "../notice/notices.ts";

/** A drop read and waiting for its confirmation. */
export type PendingImport = {
  readonly dropped: Dropped;
  readonly excluded: ExcludedPaths;
};

/** Where an entry dropped at `from` would be in the vault, inside `target`. */
const vaultPathOf = (target: NotePath | undefined, from: string): string => {
  const path = from.normalize("NFC");
  return target === undefined ? path : `${target}/${path}`;
};

/** The vault's excluded paths: its `.kushi/ignore`, or the default rules when it has none. */
const excludedPathsOf = async (vault: Vault): Promise<ExcludedPaths> => {
  const path = parseNotePath(IGNORE_FILE_PATH);
  if (path._tag === "Err") return panic(`${IGNORE_FILE_PATH} is a vault path`);
  const read = await vault.readNote(path.value);
  // A vault whose rules cannot be read imports as a new one would.
  return parseExcludedPaths(read._tag === "Ok" ? read.value.text : DEFAULT_IGNORE_TEXT);
};

/**
 * Reads what was dropped onto `target`, leaving out what the vault's rules
 * exclude without going into an excluded folder.
 */
export const readDrop = async (
  vault: Vault,
  entries: readonly DroppedEntry[],
  target: NotePath | undefined,
): AsyncResult<PendingImport, DropReadFailed> => {
  const excluded = await excludedPathsOf(vault);
  const dropped = await readDropped(entries, (from, kind) =>
    excluded.isExcluded(vaultPathOf(target, from), kind),
  );
  return dropped._tag === "Err" ? dropped : ok({ dropped: dropped.value, excluded });
};

/** Every file and folder in `entries`, by path. */
export const existingIn = (entries: readonly VaultEntry[]): Map<string, EntryKind> =>
  new Map(
    entries.flatMap((entry): [string, EntryKind][] => [
      [entry.path, entry.kind],
      ...(entry.kind === "folder" ? [...existingIn(entry.children)] : []),
    ]),
  );

/** The plan as the confirmation shows it, before any content is compared. */
export const previewImport = (
  pending: PendingImport,
  target: NotePath | undefined,
  entries: readonly VaultEntry[],
  at: Date,
): ImportPlan =>
  planImport({
    source: pending.dropped.source,
    target,
    excluded: pending.excluded,
    existing: existingIn(entries),
    identical: new Set(),
    at,
  });

/** What the confirmation says the drop holds. */
export type ImportSummary = {
  readonly notes: number;
  readonly others: number;
  readonly bytes: number;
  /** How many things are left out, and their names (a folder's ending in `/`), the first few. */
  readonly leftOut: number;
  readonly leftOutNames: readonly string[];
};

export const summaryOf = (plan: ImportPlan): ImportSummary => {
  const notes = plan.files.filter((file) => isNote(file.to)).length;
  const leftOut = [
    ...plan.excluded.map(({ from, kind }) =>
      kind === "folder" ? `${nameOf(from)}/` : nameOf(from),
    ),
    ...plan.unnamable.map(nameOf),
  ];
  return {
    notes,
    others: plan.files.length - notes,
    bytes: plan.files.reduce((sum, file) => sum + file.size, 0),
    leftOut: leftOut.length,
    leftOutNames: [...new Set(leftOut)].slice(0, 6),
  };
};

/** How the title and the sync status name what was dropped: `「aaa」`, or `「aaa」等 3 項`. */
export const sourceText = (pending: PendingImport): string => {
  const [first] = pending.dropped.source;
  const count = pending.dropped.source.length;
  return count === 1
    ? `「${first?.name ?? ""}」`
    : `「${first?.name ?? ""}」等 ${counted(count)} 項`;
};

/**
 * Whether the dropped `file` holds the same bytes as the vault's file at
 * `path`: by the hash the vault knows for it (`known`), or else by reading it.
 */
const sameContent = async (
  vault: Vault,
  file: File,
  path: NotePath,
  known: string | undefined,
): Promise<boolean> => {
  const [mine, theirs] = await Promise.all([
    fromPromise(
      async () => new Uint8Array(await file.arrayBuffer()),
      (cause) => cause,
    ),
    known === undefined ? vault.readBytes(path) : undefined,
  ]);
  if (mine._tag === "Err") return false;
  if (theirs === undefined) return (await sha256Hex(mine.value)) === known;
  if (theirs._tag === "Err") return false;
  const a = mine.value;
  const b = theirs.value;
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
};

/** A dropped file could not be read when it came to be written. */
class DroppedFileUnreadable {
  readonly _tag = "DroppedFileUnreadable";
  constructor(readonly cause: unknown) {}
}

/** What an import did, for its notice. */
export type ImportDone = { readonly plan: ImportPlan; readonly outcome: ImportOutcome };

/**
 * Copies the drop into `target`: compares the files that land on a file the
 * vault has (the same content is skipped), plans again with the vault as it
 * is now, and writes the plan into `vault`, `concurrency` files at a time,
 * calling `onProgress` once the plan is made and after each file.
 */
export const importInto = async (
  vault: Vault,
  pending: PendingImport,
  target: NotePath | undefined,
  at: Date,
  options: {
    readonly concurrency?: number;
    readonly onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<ImportDone> => {
  const listed = await vault.listTree();
  const base: Omit<ImportInput, "identical"> = {
    source: pending.dropped.source,
    target,
    excluded: pending.excluded,
    existing: existingIn(listed._tag === "Ok" ? listed.value : []),
    at,
  };
  const hashes = remoteOf(vault)?.hashes?.();
  const identical = new Set<string>();
  for (const { from, to } of filesToCompare(base)) {
    const file = pending.dropped.files.get(from);
    if (file !== undefined && (await sameContent(vault, file, to, hashes?.get(to)))) {
      identical.add(from);
    }
  }
  const plan = planImport({ ...base, identical });
  options.onProgress?.(0, plan.files.length);
  const outcome = await runImport(plan, {
    writer: vault,
    ...options,
    read: async (from) => {
      const file = pending.dropped.files.get(from);
      if (file === undefined) return err(new DroppedFileUnreadable(from));
      return fromPromise(
        async () => new Uint8Array(await file.arrayBuffer()),
        (cause) => new DroppedFileUnreadable(cause),
      );
    },
  });
  return { plan, outcome };
};

/** The folder as the notice names it: its path from the root, or the vault's name for the root. */
export const shownFolder = (vaultName: string, target: NotePath | undefined): string =>
  target === undefined ? vaultName : target.split("/").join(" / ");

const counted = (count: number): string => count.toLocaleString("zh-TW");

/** What was imported, as a sentence: `1 篇筆記和 2 個其他檔案`. */
const importedText = (notes: number, others: number): string =>
  [
    ...(notes > 0 ? [`${counted(notes)} 篇筆記`] : []),
    ...(others > 0 ? [`${counted(others)} 個其他檔案`] : []),
  ].join("和 ");

/** The notice that says how an import went (Notice in docs/design-system.md). */
export const importNotice = (
  done: ImportDone,
  folder: string,
  stamp: string,
  dismiss: () => void,
): Notice => {
  const { plan, outcome } = done;
  const notes = outcome.written.filter((file) => isNote(file.to)).length;
  const others = outcome.written.length - notes;
  const renamed = plan.renamed.filter(({ to }) => outcome.written.some((file) => file.to === to));
  const what =
    notes + others > 0
      ? `已把 ${importedText(notes, others)}匯入「${folder}」。`
      : plan.skipped.length > 0
        ? `「${folder}」裡已經有這些檔案，沒有匯入任何東西。`
        : "沒有可以匯入的檔案。";
  const copies =
    renamed.length === 0
      ? ""
      : renamed.every(({ to }) => isNote(to))
        ? `${counted(renamed.length)} 篇和已有的筆記同名但內容不同，另存成「…（匯入 ${stamp}）」。`
        : `${counted(renamed.length)} 個和已有的檔案同名但內容不同，另存成「…（匯入 ${stamp}）」。`;
  const failed =
    outcome.failed.length === 0 ? "" : `${counted(outcome.failed.length)} 個檔案沒有匯入。`;
  return failed === ""
    ? { key: "import-done", tone: "info", text: `${what}${copies}` }
    : {
        key: "import-done",
        tone: "warn",
        text: `${what}${copies}${failed}`,
        actions: [{ label: "關閉", run: dismiss }],
      };
};
