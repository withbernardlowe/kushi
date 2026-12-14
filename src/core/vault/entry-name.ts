import { err, ok, type Result } from "../../lib/result/index.ts";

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

/** Something in the same folder already has the name, letters in any case. */
export class NameTaken {
  readonly _tag = "NameTaken";
  constructor(readonly taken: string) {}
}

export type NameProblem = BlankName | NameWithSlash | DotName | NameTaken;

/**
 * Checks `name` as the new name of a file or folder among `others`, the
 * names of everything else in its folder. A name differing from one of them
 * only in case is taken too: macOS and Windows keep such names apart badly.
 */
export const checkEntryName = (
  name: string,
  others: readonly string[],
): Result<string, NameProblem> => {
  if (name.trim() === "") return err(new BlankName());
  if (name.includes("/") || name.includes("\\")) return err(new NameWithSlash());
  if (name.startsWith(".")) return err(new DotName());
  const lower = name.toLowerCase();
  const taken = others.find((other) => other.toLowerCase() === lower);
  return taken === undefined ? ok(name) : err(new NameTaken(taken));
};
