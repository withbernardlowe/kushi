import type { NotePath } from "@kushi/core/core/vault/index.ts";

/** Where in the note list the person is: what it takes to be there again in a list made anew. */
export type ListPlace = {
  /** How many notes are listed. */
  readonly count: number;
  readonly scrollTop: number;
};

/** Where the note list last taken away was left. */
export type LeftListPlace = {
  /** The filter folder it was narrowed to, undefined for the whole vault, and its place. */
  readonly leave: (filterFolder: NotePath | undefined, place: ListPlace) => void;
  /** The place left, when the list was narrowed to the same folder. */
  readonly leftIn: (filterFolder: NotePath | undefined) => ListPlace | undefined;
};

export const createLeftListPlace = (): LeftListPlace => {
  let left: { filterFolder: NotePath | undefined; place: ListPlace } | undefined;
  return {
    leave: (filterFolder, place) => {
      left = { filterFolder, place };
    },
    leftIn: (filterFolder) => (left?.filterFolder === filterFolder ? left?.place : undefined),
  };
};
