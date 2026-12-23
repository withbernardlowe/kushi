// Excluded paths (排除路徑): the paths sync treats as if they did not exist,
// in both directions. The rules live in the vault's `.kushi/ignore`, in
// gitignore syntax, and sync like any other file, so every device leaves out
// the same things.

import { decodeUtf8 } from "../lib/utf8/index.ts";

/** Where a vault keeps its rules. */
export const IGNORE_FILE_PATH = ".kushi/ignore";

/** Where a device keeps its own sync state; never synced, whatever the rules say. */
export const LOCAL_STATE_FOLDER = ".kushi/local";

/** The rules a new vault starts with. */
export const DEFAULT_IGNORE_TEXT = `# Paths Kushi does not sync (gitignore syntax).
node_modules/
.git/
.DS_Store
Thumbs.db
desktop.ini
.obsidian/
# Every other folder whose name starts with a dot, except Kushi's own.
.*/
!.kushi/
.kushi/local/
`;

/** Whether a path is a file or a folder: a rule ending in `/` only matches folders. */
export type EntryKind = "file" | "folder";

/** A vault's rules, ready to ask about paths. */
export type ExcludedPaths = {
  /** Whether sync leaves `path` out: it, or a folder above it, is excluded. */
  readonly isExcluded: (path: string, kind: EntryKind) => boolean;
};

type Rule = {
  readonly negated: boolean;
  readonly folderOnly: boolean;
  readonly pattern: RegExp;
};

const escapeRegExp = (text: string): string => text.replace(/[.+^${}()|\\]/g, "\\$&");

/** The regular expression source of a glob; `/` only matches `/`. */
const globSource = (glob: string): string => {
  let source = "";
  let at = 0;
  while (at < glob.length) {
    const char = glob.charAt(at);
    if (glob.startsWith("**/", at)) {
      source += "(?:.*/)?";
      at += 3;
    } else if (glob.startsWith("/**", at) && at + 3 === glob.length) {
      source += "/.*";
      at += 3;
    } else if (glob.startsWith("**", at)) {
      source += ".*";
      at += 2;
    } else if (char === "*") {
      source += "[^/]*";
      at += 1;
    } else if (char === "?") {
      source += "[^/]";
      at += 1;
    } else if (char === "[") {
      const end = glob.indexOf("]", at + 2);
      if (end === -1) {
        source += "\\[";
        at += 1;
      } else {
        const inside = glob.slice(at + 1, end).replace(/^!/, "^");
        source += `[${inside.replace(/\\/g, "\\\\")}]`;
        at = end + 1;
      }
    } else {
      source += escapeRegExp(char);
      at += 1;
    }
  }
  return source;
};

const parseRule = (line: string): Rule | undefined => {
  let text = line.replace(/(?<!\\)\s+$/, "");
  if (text === "" || text.startsWith("#")) return undefined;
  const negated = text.startsWith("!");
  if (negated) text = text.slice(1);
  text = text.replace(/^\\([#!])/, "$1");
  const folderOnly = text.endsWith("/");
  if (folderOnly) text = text.slice(0, -1);
  if (text === "") return undefined;
  // A slash anywhere but the end anchors the pattern to the root;
  // otherwise it matches a name at any depth.
  const anchored = text.includes("/");
  const glob = text.replace(/^\//, "");
  const prefix = anchored ? "^" : "^(?:.*/)?";
  return { negated, folderOnly, pattern: new RegExp(`${prefix}${globSource(glob)}$`) };
};

/** Last matching rule wins, as in gitignore. */
const excludedByRules = (rules: readonly Rule[], path: string, kind: EntryKind): boolean => {
  let excluded = false;
  for (const rule of rules) {
    if (rule.folderOnly && kind !== "folder") continue;
    if (rule.pattern.test(path)) excluded = !rule.negated;
  }
  return excluded;
};

/** The rules of a vault whose `.kushi/ignore` holds `content`; the defaults without one, or one not in UTF-8. */
export const excludedPathsIn = (content: Uint8Array<ArrayBuffer> | undefined): ExcludedPaths => {
  const text = content === undefined ? undefined : decodeUtf8(content);
  return parseExcludedPaths(text?._tag === "Ok" ? text.value : DEFAULT_IGNORE_TEXT);
};

const isLocalState = (path: string): boolean =>
  path === LOCAL_STATE_FOLDER || path.startsWith(`${LOCAL_STATE_FOLDER}/`);

/** The rules written in `text` (the content of `.kushi/ignore`). */
export const parseExcludedPaths = (text: string): ExcludedPaths => {
  const rules = text
    .split(/\r?\n/)
    .map(parseRule)
    .filter((rule) => rule !== undefined);
  return {
    isExcluded: (path, kind) => {
      if (isLocalState(path)) return true;
      // As in git, nothing inside an excluded folder can be taken back.
      const parts = path.split("/");
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const prefix = parts.slice(0, depth).join("/");
        const prefixKind = depth < parts.length ? "folder" : kind;
        if (excludedByRules(rules, prefix, prefixKind)) return true;
      }
      return false;
    },
  };
};
