import { err, ok, type Result } from "../../lib/result/index.ts";
import { matchKey } from "./match-key.ts";

/** The name is empty, or only spaces. */
export class BlankName {
  readonly _tag = "BlankName";
}

/** The name has a `/` or `\`, which would put it in another folder. */
export class NameWithSlash {
  readonly _tag = "NameWithSlash";
}

/** The name starts with `.`: a dot entry, which the vault does not list. */
export class DotName {
  readonly _tag = "DotName";
}

/** Something in the same folder already has the name, as matched (`matchKey`): letters in any case or width. */
export class NameTaken {
  readonly _tag = "NameTaken";
  constructor(readonly taken: string) {}
}

export type NameProblem = BlankName | NameWithSlash | DotName | NameTaken;

/**
 * Checks `name` as the new name of a file or folder among `others`, the
 * names of everything else in its folder. A name differing from one of them
 * only in case or in the width of its letters is taken too: macOS and
 * Windows keep such names apart badly, and the quick switcher finds them alike.
 */
export const checkEntryName = (
  name: string,
  others: readonly string[],
): Result<string, NameProblem> => {
  if (name.trim() === "") return err(new BlankName());
  if (name.includes("/") || name.includes("\\")) return err(new NameWithSlash());
  if (name.startsWith(".")) return err(new DotName());
  const key = matchKey(name);
  const taken = others.find((other) => matchKey(other) === key);
  return taken === undefined ? ok(name) : err(new NameTaken(taken));
};
