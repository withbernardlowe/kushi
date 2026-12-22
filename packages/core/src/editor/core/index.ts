export {
  applyEditIntent,
  type EditIntent,
  createState,
  type Edit,
  type EditorState,
  indentsItems,
  type LineChange,
  positionAfter,
  positionBefore,
  selectAll,
  selectedText,
  setSelection,
} from "./edit-intents.ts";
export {
  type NoteText,
  type Line,
  type LineEnding,
  lineCount,
  lineText,
  parseNoteText,
  serializeNoteText,
} from "./note-text.ts";
export {
  type BlockKind,
  type BlockLine,
  type BlockPart,
  codeBlockContent,
  sameBlockLine,
  scanBlocks,
} from "./blocks.ts";
export {
  describeLine,
  type Embed,
  type ImageSize,
  embedsOf,
  isListLine,
  type HeadingLevel,
  type InlineStyle,
  type Link,
  type LineDescription,
  type Span,
  type SpanRole,
  type TaskState,
  type TextRange,
} from "./line-description.ts";
export { type LinkQuery, linkQueryAt } from "./link-completion.ts";
export { taskBoxOf } from "./list-editing.ts";
export { describeNoteLine, noteContextOf } from "./note-context.ts";
export {
  openingMarkLineStart,
  openingMarkEnd,
  linesShowingSource,
  stepInHangingText,
} from "./opening-mark.ts";
export {
  caret,
  comparePositions,
  isCollapsed,
  orderedRange,
  type Position,
  type Selection,
  selectionTouches,
} from "./selection.ts";
export {
  changesText,
  editKindOf,
  type EditKind,
  emptyHistory,
  type History,
  recordEdit,
  redo,
  STEP_PAUSE_MS,
  UNDO_STEP_LIMIT,
  undo,
} from "./history.ts";
export {
  linkNameOf,
  linkNamesIn,
  linkReplacements,
  type Moves,
  type MovePlan,
  type NoteRewrite,
  type Replacement,
  rewriteLinks,
} from "./link-rewrite.ts";
export type { NoteToCheck } from "./link-sources.ts";
export { notesLinkingTo } from "./linking-notes.ts";
export { type Preview, previewOf } from "./preview.ts";
export { replaceRanges } from "./replacing.ts";
export {
  type Appended,
  appendToSection,
  type Heading,
  InvalidHeading,
  parseHeading,
} from "./append.ts";
