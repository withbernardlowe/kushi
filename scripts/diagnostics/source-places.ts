// Turns the places in a stack, which name the deployed files, back into places
// in the source, with the source maps deployed beside those files. Only the
// newest build is deployed, so only its stacks can be turned back.
import { SourceMap } from "node:module";
import { posix } from "node:path";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import type { DiagnosticsFetch } from "./problem.ts";

/**
 * One place in a stack, as the log holds it: core's `StackFrame`, read here on
 * its own because Node cannot load that module without a build.
 */
export type Frame = { readonly source: string; readonly line: number; readonly column: number };

/** `value` as a stack; undefined when it is none. */
export const stackIn = (value: unknown): readonly Frame[] | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const frames = value.flatMap((each: unknown): Frame[] => {
    if (!isRecord(each)) return [];
    const { source, line, column } = each;
    return typeof source === "string" &&
      /^[\w.$-]+$/.test(source) &&
      typeof line === "number" &&
      typeof column === "number"
      ? [{ source, line, column }]
      : [];
  });
  return frames.length === value.length ? frames : undefined;
};

export type SourcePlaces = {
  /** The place in the source, such as `apps/web/src/main.tsx:3:5`; undefined when it cannot be told. */
  place(frame: Frame, commit: string | undefined): Promise<string | undefined>;
  /** Why some places could not be told, and what to do about it. */
  notes(): readonly string[];
};

/** Whether two commits are one: the app may tell only the start of its own. */
const isSameCommit = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

/** Where the build puts its files, as the paths in its source maps go from there. */
const ASSETS = "apps/web/dist/assets";

const howToBuild = (commit: string): string => {
  const folder = `../kushi-${commit.slice(0, 7)}`;
  return [
    `  git worktree add ${folder} ${commit}`,
    `  cd ${folder} && pnpm install && pnpm --filter @kushi/web build`,
    "  pnpm --filter @kushi/web exec vite preview --port 4173",
    "and run this command again with --app http://localhost:4173.",
  ].join("\n");
};

/** Reads the source maps of the app at the origin `app`. */
export const sourcePlaces = (app: string, fetch: DiagnosticsFetch): SourcePlaces => {
  const notes = new Set<string>();
  const files = new Map<string, Promise<unknown>>();
  /** The JSON at `path`; undefined when there is none: a file the app does not have gives its index.html. */
  const json = (path: string): Promise<unknown> => {
    const known = files.get(path);
    if (known !== undefined) return known;
    const read = fetch(`${app}${path}`, { signal: AbortSignal.timeout(30_000) })
      .then(async (response): Promise<unknown> => (response.ok ? await response.json() : undefined))
      .catch(() => undefined);
    files.set(path, read);
    return read;
  };

  const maps = new Map<string, Promise<SourceMap | undefined>>();
  const mapOf = (file: string): Promise<SourceMap | undefined> => {
    const known = maps.get(file);
    if (known !== undefined) return known;
    const read = json(`/assets/${file}.map`).then((map) => {
      if (!isRecord(map) || typeof map["mappings"] !== "string" || !Array.isArray(map["sources"])) {
        notes.add(`${app} has no source map for ${file}.`);
        return undefined;
      }
      return new SourceMap({
        file,
        version: 3,
        sources: map["sources"].map(String),
        sourcesContent: [],
        names: [],
        mappings: map["mappings"],
        sourceRoot: "",
      });
    });
    maps.set(file, read);
    return read;
  };

  return {
    async place({ source, line, column }, commit) {
      const version = await json("/version.json");
      const deployed = isRecord(version) ? version["commit"] : undefined;
      if (typeof deployed !== "string") {
        notes.add(`Stacks are as they were logged: ${app}/version.json could not be read.`);
        return undefined;
      }
      if (commit !== undefined && !isSameCommit(commit, deployed)) {
        notes.add(
          `Stacks of commit ${commit} are as they were logged: ${app} now runs ${deployed}. To turn them back into places in the source, build that commit:\n${howToBuild(commit)}`,
        );
        return undefined;
      }
      const entry = (await mapOf(source))?.findEntry(line - 1, column - 1);
      // Past the last mapping of a line it gives one of another line.
      if (entry === undefined || !("originalSource" in entry)) return undefined;
      if (entry.generatedLine !== line - 1) return undefined;
      const path = posix.normalize(posix.join(ASSETS, entry.originalSource));
      return `${path}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
    },
    notes: () => [...notes],
  };
};
