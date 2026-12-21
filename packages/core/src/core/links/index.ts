export {
  createLinkSearch,
  type LinkSearch,
  type LinkSuggestion,
  SUGGESTION_LIMIT,
} from "./link-search.ts";
export {
  markdownDestinationPath,
  percentDecoded,
  resolveLink,
  resolveMarkdownDestination,
} from "./link-resolve.ts";
export { linkTextOf, sharesName } from "./link-text.ts";
export { type MarkedPiece, markedPieces, type MatchRange, matchRangesOf } from "./match-ranges.ts";
export { searchKey, searchTermsOf } from "./search-key.ts";
export {
  type LinkName,
  type LinkNameSource,
  type LinkTarget,
  filesAfterMoves,
  hasNoteNamed,
  type VaultFiles,
  vaultFilesOf,
  vaultFilesOfPaths,
} from "./vault-files.ts";
