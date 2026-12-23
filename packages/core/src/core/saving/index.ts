export { AUTOSAVE_DELAY_MS, type Autosave, type Clock, createAutosave } from "./autosave.ts";
export { type AutosaveGroup, createAutosaveGroup, type TrackedAutosave } from "./autosave-group.ts";
export {
  decideSave,
  openForEditing,
  type SaveDecision,
  type SavedNote,
  type SaveError,
  type SaveOutcome,
  restoreNote,
  saveNote,
} from "./note-save.ts";
export { conflictCopyName, isConflictCopyName } from "./conflict-copy.ts";
