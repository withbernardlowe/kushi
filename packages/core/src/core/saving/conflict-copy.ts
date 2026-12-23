import { withoutNoteExtension } from "../vault/note-path.ts";

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** `MM-DD HH.mm` in the computer's local time: when a copy was made, in its name. */
export const stampOf = (at: Date): string =>
  `${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())} ` +
  `${twoDigits(at.getHours())}.${twoDigits(at.getMinutes())}`;

/**
 * The file name of a conflict copy (GLOSSARY: 衝突副本) of the note named
 * `noteName` (`散步.md`), made at `at`: `散步（Kushi 衝突 12-10 09.05）.md`.
 * When that name is in `taken`, a number goes after the time, counting up
 * from 2, so an earlier copy is never written over.
 */
export const conflictCopyName = (
  noteName: string,
  at: Date,
  taken: ReadonlySet<string>,
): string => {
  const base = withoutNoteExtension(noteName);
  const stamp = stampOf(at);
  const named = (count: number) =>
    `${base}（Kushi 衝突 ${stamp}${count === 1 ? "" : ` ${count}`}）.md`;
  let count = 1;
  while (taken.has(named(count))) count += 1;
  return named(count);
};

/** What `conflictCopyName` puts after the note's name. */
const COPY_MARK = /^（Kushi 衝突 \d\d-\d\d \d\d\.\d\d(?: \d+)?）$/u;

/** Whether `name` is one `conflictCopyName` gives a conflict copy of the note named `noteName`, whenever made. */
export const isConflictCopyName = (name: string, noteName: string): boolean => {
  const base = withoutNoteExtension(noteName);
  return (
    name.startsWith(base) &&
    name.endsWith(".md") &&
    COPY_MARK.test(name.slice(base.length, -".md".length))
  );
};
