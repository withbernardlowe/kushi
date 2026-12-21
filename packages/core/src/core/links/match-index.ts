import type { LinkTarget } from "./vault-files.ts";

/**
 * Every name and path search key of a listing written one after another into a
 * single string, each followed by a line break. Finding a term is then a
 * single string search over the whole listing rather than one per file,
 * which keeps a scan of 100,000 files within a frame.
 */
export type MatchIndex = {
  readonly text: string;
  /** Where each field (a name or path search key) starts in `text`, in order. */
  readonly fieldStarts: Int32Array;
  /** Which target each field belongs to. */
  readonly fieldTargets: Int32Array;
  /** Which of its target's names a field is, or -1 for its path. */
  readonly fieldNames: Int32Array;
  /** The first field of each target, and one more for the end. */
  readonly targetFields: Int32Array;
  /** How long each name field's name is as shown (its text, not its key). */
  readonly nameLengths: Int32Array;
  /** Room for a scan's own bookkeeping, one entry per field, reused by every scan. */
  readonly scratch: {
    /** Which terms each field holds, a bit each. */
    readonly holds: Uint32Array;
    /** Whether a name field starts with one of the terms. */
    readonly starts: Uint8Array;
  };
};

/** A field that is a target's path key rather than one of its names. */
export const PATH_FIELD = -1;

/** The index of `targets`, built once per listing (`vaultFilesOf`). */
export const buildMatchIndex = (targets: readonly LinkTarget[]): MatchIndex => {
  const fieldCount = targets.reduce((count, target) => count + target.names.length + 1, 0);
  const fieldStarts = new Int32Array(fieldCount);
  const fieldTargets = new Int32Array(fieldCount);
  const fieldNames = new Int32Array(fieldCount);
  const targetFields = new Int32Array(targets.length + 1);
  const nameLengths = new Int32Array(fieldCount);
  const keys: string[] = [];
  let field = 0;
  let offset = 0;
  const add = (key: string, target: number, name: number, length: number) => {
    fieldStarts[field] = offset;
    nameLengths[field] = length;
    fieldTargets[field] = target;
    fieldNames[field] = name;
    keys.push(key);
    offset += key.length + 1;
    field++;
  };
  targets.forEach((target, index) => {
    targetFields[index] = field;
    target.names.forEach((name, nameIndex) =>
      add(name.searchKey, index, nameIndex, name.text.length),
    );
    add(target.pathSearchKey, index, PATH_FIELD, 0);
  });
  targetFields[targets.length] = field;
  // Neither terms nor fields hold whitespace, so no term can run from one field into the next.
  return {
    text: `${keys.join("\n")}\n`,
    fieldStarts,
    fieldTargets,
    fieldNames,
    targetFields,
    nameLengths,
    scratch: { holds: new Uint32Array(fieldCount), starts: new Uint8Array(fieldCount) },
  };
};
