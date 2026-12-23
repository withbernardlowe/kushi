/**
 * The moves and renames Kushi made in the open vault since it was opened, so
 * that an address from before one, further back in the browser's history,
 * still finds what it named. Moves made outside Kushi are not known.
 */
import { createContext, useContext } from "react";
import { isWithin, movedAlong, type NotePath } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

export type Moves = {
  /** Files or folders were moved, each from a path to another. */
  readonly add: (moves: Iterable<readonly [from: NotePath, to: NotePath]>) => void;
  /**
   * Where what was at `path` may be now, the likeliest first; none when
   * nothing there was moved. More than one when the path was taken again
   * after a move, and what took it moved too: the last there comes first.
   * Only for a path with nothing at it now.
   */
  readonly placesOf: (path: NotePath) => readonly NotePath[];
};

export const createMoves = (): Moves => {
  const made: (readonly [from: NotePath, to: NotePath])[] = [];
  return {
    add: (moves) => void made.push(...moves),
    placesOf: (path) =>
      made
        .flatMap(([from], index) =>
          isWithin(path, from)
            ? [made.slice(index).reduce((at, [was, is]) => movedAlong(at, was, is), path)]
            : [],
        )
        .toReversed(),
  };
};

/** The root route provides it along with the open vault. */
export const MovesContext = createContext<Moves | undefined>(undefined);

export const useMoves = (): Moves =>
  useContext(MovesContext) ?? panic("useMoves outside an open vault");
