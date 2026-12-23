// What a field of a diagnostic event may hold. Everything here is something
// the code itself makes up: numbers, flags, words from a fixed list, IDs, an
// error's tag, a place in the code, a path (which leaves the device only as a
// token). No field takes any text, so a note's name or content put in one
// does not compile, and what gets past the types is left out when the event
// is recorded. The one exception is what the person writes about a problem
// to have it sent (`personsWords`).
import { type NotePath, parseNotePath } from "../../core/vault/index.ts";
import { isRecord } from "../../lib/record/index.ts";
import { type MarkerCode, parseMarkerCode } from "./marker-code.ts";
import {
  type EntryKind,
  extensionOf,
  parseExtension,
  parsePathToken,
  type PathKey,
  type PathToken,
  pathToken,
} from "./path-token.ts";

/** One field of a kind of event: `Value` as recorded, `Sent` as it leaves the device. */
export type Field<Value, Sent = Value> = {
  /** Reads a recorded value; undefined when `raw` is not one, and the field is left out. */
  readonly parse: (raw: unknown) => Value | undefined;
  /** Reads a sent value, as `parse` does a recorded one. */
  readonly parseSent: (raw: unknown) => Sent | undefined;
  /** Whether it holds a path, which leaves the device only as a token. */
  readonly holdsPath: boolean;
  /** A recorded value as it is sent; undefined for a path without a `key`. */
  readonly send: (raw: unknown, key: PathKey | undefined) => Sent | undefined;
};

/** A field an event may go without. */
export type OptionalField<Value, Sent = Value> = Field<Value, Sent> & { readonly optional: true };

const plain = <Value>(parse: (raw: unknown) => Value | undefined): Field<Value> => ({
  parse,
  parseSent: parse,
  holdsPath: false,
  send: (raw) => parse(raw),
});

// IDs --------------------------------------------------------------------

declare const idBrand: unique symbol;

/** The ID of an event, an operation, a request, a device, a vault or a commit. */
export type DiagnosticId = string & { readonly [idBrand]: true };

const isDiagnosticId = (raw: string): raw is DiagnosticId => /^[\w-]{1,64}$/.test(raw);

/** `raw` as an ID: up to 64 letters, digits, `-` and `_`. Undefined when it is not one. */
export const diagnosticId = (raw: unknown): DiagnosticId | undefined =>
  typeof raw === "string" && isDiagnosticId(raw) ? raw : undefined;

// Errors -----------------------------------------------------------------

declare const errorTagBrand: unique symbol;

/** The `_tag` of an expected error. */
export type ErrorTag = string & { readonly [errorTagBrand]: true };

const isErrorTag = (raw: string): raw is ErrorTag => /^[A-Z][A-Za-z0-9]{0,63}$/.test(raw);

const parseErrorTag = (raw: unknown): ErrorTag | undefined =>
  typeof raw === "string" && isErrorTag(raw) ? raw : undefined;

/** The tag of `error`, whose `_tag` the types know: one of a fixed set, not any text. */
export const errorTagOf = <Tag extends string>(
  error: { readonly _tag: Tag } & (string extends Tag ? never : unknown),
): ErrorTag | undefined => parseErrorTag(error._tag);

// Places in the code -----------------------------------------------------

declare const sourceFileBrand: unique symbol;

/** The name of a file of Kushi's code, such as `index-B1x2.js`, without where it is. */
export type SourceFile = string & { readonly [sourceFileBrand]: true };

/** One place in a stack: the file of code, and the line and column in it, from 1. */
export type StackFrame = {
  readonly source: SourceFile;
  readonly line: number;
  readonly column: number;
};

const isSourceFile = (raw: string): raw is SourceFile =>
  /^[\w.$-]{1,100}\.(?:js|mjs|cjs|jsx|ts|tsx)$/.test(raw);

/** The most frames of a stack an event keeps, from where it was thrown. */
export const STACK_FRAMES = 30;

/**
 * A place in the code: `file` is the URL or path a stack names. Only its last
 * segment is kept, as the folders may name a person. Undefined when that is
 * not a file of code.
 */
export const stackFrame = (file: string, line: number, column: number): StackFrame | undefined => {
  const source = (file.split(/[?#]/)[0] ?? "").split(/[/\\]/).at(-1) ?? "";
  return isSourceFile(source) && Number.isInteger(line) && Number.isInteger(column)
    ? { source, line, column }
    : undefined;
};

const parseStack = (raw: unknown): readonly StackFrame[] | undefined =>
  Array.isArray(raw)
    ? raw.slice(0, STACK_FRAMES).flatMap((each: unknown) => {
        if (!isRecord(each)) return [];
        const { source, line, column } = each;
        const frame =
          typeof source === "string" && typeof line === "number" && typeof column === "number"
            ? stackFrame(source, line, column)
            : undefined;
        return frame === undefined ? [] : [frame];
      })
    : undefined;

// Problem markers --------------------------------------------------------

declare const wordsBrand: unique symbol;

/** What the person wrote about a problem, told that it is sent as it is. */
export type PersonsWords = string & { readonly [wordsBrand]: true };

/** The most of it, in UTF-16 code units, as a text field's `maxLength` counts. */
export const MARKER_WORDS_MOST = 500;

const isPersonsWords = (raw: string): raw is PersonsWords =>
  raw !== "" && raw.length <= MARKER_WORDS_MOST;

/**
 * What the person wrote in 標記問題…, to be sent as it is; undefined when that
 * is nothing. Only for that: no other text may leave the device.
 */
export const personsWords = (typed: unknown): PersonsWords | undefined => {
  if (typeof typed !== "string") return undefined;
  const words = typed.trim().slice(0, MARKER_WORDS_MOST);
  return isPersonsWords(words) ? words : undefined;
};

// Paths ------------------------------------------------------------------

/** A path as recorded. It stays on the device; what is sent is a `SentPath`. */
export type RecordedPath = {
  readonly kind: EntryKind;
  readonly path: NotePath;
  /** The file's size, in bytes. */
  readonly size?: number;
};

/** A path as sent: its token, its extension (`extensionOf`) and its size in bytes. */
export type SentPath = {
  readonly token: PathToken;
  readonly extension?: string;
  readonly size?: number;
};

/** The file at `path`, and its size in bytes when known, for a path field. */
export const fileAt = (path: NotePath, size?: number): RecordedPath => ({
  kind: "file",
  path,
  ...(size === undefined ? {} : { size }),
});

/** The folder at `path`, for a path field. */
export const folderAt = (path: NotePath): RecordedPath => ({ kind: "folder", path });

const parseNumber = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;

const sizeIn = (record: Record<string, unknown>): { readonly size?: number } => {
  const size = parseNumber(record["size"]);
  return size === undefined ? {} : { size };
};

const parseRecordedPath = (raw: unknown): RecordedPath | undefined => {
  if (!isRecord(raw)) return undefined;
  const { kind, path } = raw;
  if ((kind !== "file" && kind !== "folder") || typeof path !== "string") return undefined;
  const parsed = parseNotePath(path);
  return parsed._tag === "Ok" ? { kind, path: parsed.value, ...sizeIn(raw) } : undefined;
};

const parseSentPath = (raw: unknown): SentPath | undefined => {
  if (!isRecord(raw)) return undefined;
  const token = parsePathToken(raw["token"]);
  if (token === undefined) return undefined;
  const extension = parseExtension(raw["extension"]);
  return { token, ...(extension === undefined ? {} : { extension }), ...sizeIn(raw) };
};

const sendPath = (raw: unknown, key: PathKey | undefined): SentPath | undefined => {
  const recorded = parseRecordedPath(raw);
  if (recorded === undefined || key === undefined) return undefined;
  const { kind, path, size } = recorded;
  const extension = kind === "file" ? extensionOf(path) : undefined;
  return {
    token: pathToken(key, kind, path),
    ...(extension === undefined ? {} : { extension }),
    ...(size === undefined ? {} : { size }),
  };
};

const PATH: Field<RecordedPath, SentPath> = {
  parse: parseRecordedPath,
  parseSent: parseSentPath,
  holdsPath: true,
  send: sendPath,
};

// The fields -------------------------------------------------------------

/** The kinds of field. An event kind's fields are made with these, and only these. */
export const field = {
  /** A count, a size in bytes, a status code, or a time in milliseconds. */
  number: plain(parseNumber),

  boolean: plain((raw) => (typeof raw === "boolean" ? raw : undefined)),

  /** One of a fixed list of words. */
  oneOf: <const Word extends string>(words: readonly Word[]): Field<Word> =>
    plain((raw) => words.find((word) => word === raw)),

  /** Some of a fixed list of words, in the list's order. */
  someOf: <const Word extends string>(words: readonly Word[]): Field<readonly Word[]> =>
    plain((raw) => (Array.isArray(raw) ? words.filter((word) => raw.includes(word)) : undefined)),

  /** An ID (`diagnosticId`). */
  id: plain(diagnosticId),

  /** The `_tag` of an expected error (`errorTagOf`). */
  errorTag: plain(parseErrorTag),

  /** Where an exception was thrown: up to `STACK_FRAMES` of `stackFrame`, and never its message. */
  stack: plain(parseStack),

  /** The code of a problem marker (`markerCodeOf`). */
  markerCode: plain<MarkerCode>(parseMarkerCode),

  /** What the person wrote about a problem (`personsWords`): for `ProblemMarker` only. */
  words: plain(personsWords),

  /** How long each step took, in milliseconds: what `Operation.step` counts. */
  steps: <const Step extends string>(
    steps: readonly Step[],
  ): Field<{ readonly [Name in Step]?: number }> =>
    plain((raw) => {
      if (!isRecord(raw)) return undefined;
      const took: { [Name in Step]?: number } = {};
      for (const step of steps) {
        const ms = parseNumber(raw[step]);
        if (ms !== undefined) took[step] = ms;
      }
      return took;
    }),

  /** A path in the vault (`fileAt`, `folderAt`), which leaves the device as a token. */
  path: PATH,

  /** `of`, in an event that may go without it. */
  optional: <Value, Sent>(of: Field<Value, Sent>): OptionalField<Value, Sent> => ({
    ...of,
    optional: true,
  }),
};
