/** A tasks file as JSON gives it, before its shape is checked. */
export type RawTasksFile = Readonly<Record<string, unknown>>;

/**
 * Brings a file of one version to the shape of the next. It runs before the
 * shape is checked, so it takes nothing for granted: what it does not
 * recognise it leaves as it is, for the check to find.
 */
export type UpgradeStep = (file: RawTasksFile) => RawTasksFile;

/**
 * The steps from version 1 to the current one: the first goes from 1 to 2,
 * and so on. None yet, as version 1 is the current one.
 *
 * To change the format so that an older Kushi could no longer use it:
 * 1. add the step here, at the end; the current version is counted from this list;
 * 2. add an example of the new version to `tasks-file-examples.ts`, leaving the others as they are;
 * 3. change the types in `task.ts`, and the reading and writing in `tasks-file.ts`, to the new shape.
 * A field only added needs no new version: a Kushi that does not know it keeps it.
 */
export const upgradeSteps: readonly UpgradeStep[] = [];

/** `file`, of version `from`, in the shape of the version after the last of `steps`. */
export const upgrade = (
  file: RawTasksFile,
  from: number,
  steps: readonly UpgradeStep[] = upgradeSteps,
): RawTasksFile => steps.slice(from - 1).reduce((last, step) => step(last), file);
