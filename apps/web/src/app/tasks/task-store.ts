import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import {
  addTask,
  changeTask,
  type ChangeStamp,
  cleanTitle,
  type Day,
  emptyTasksFile,
  NewerTasksFile,
  parseTasksFile,
  reapplyTasks,
  type Task,
  type TaskEdit,
  taskStorePath,
  type TasksFile,
  UnreadableTasksFile,
  writeTasksFile,
} from "@kushi/core/core/tasks/index.ts";
import { type AutosaveGroup, type Clock, createAutosave } from "@kushi/core/core/saving/index.ts";
import {
  childPath,
  type FileVersion,
  sameVersion,
  type Vault,
} from "@kushi/core/core/vault/index.ts";
import { match, panic } from "@kushi/core/lib/result/index.ts";
import type { Notices } from "../notice/notices.ts";
import type { ComingBack } from "../vault/coming-back.ts";

/** Why the tasks cannot be changed now. */
export type TasksOff =
  /** Not read yet. */
  | { readonly _tag: "NotRead" }
  /** The vault could not give the file: offline, say. Never taken for a vault with no tasks. */
  | { readonly _tag: "ReadFailed" }
  /** Written by a newer Kushi; what this one makes of it, if anything, is shown. */
  | NewerTasksFile
  | UnreadableTasksFile;

/** What the task store shows: the tasks, and why they cannot be changed, if so. */
export type TasksShown = {
  readonly file: TasksFile;
  /** Undefined while they can be changed. */
  readonly off: TasksOff | undefined;
};

/**
 * The task store (任務庫) of the open vault, for everything that shows or
 * changes tasks: one reading of the file, one way to write it. A change is
 * shown at once and written about a second later (`createAutosave`). The
 * file is made with the first task, never before.
 */
export type TaskStore = {
  readonly getSnapshot: () => TasksShown;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads the file, or reads it again if something else changed it. Resolves once `getSnapshot` tells. */
  readonly read: () => Promise<void>;
  /**
   * Adds an open task. False when it was not: the title is blank, or the
   * tasks cannot be changed. One added before the file was read waits for it.
   */
  readonly add: (title: string, day: Day | null) => boolean;
  /** Edits a task (`changeTask`): title, status, day, deleted. False when the tasks cannot be changed. */
  readonly change: (id: string, edit: TaskEdit) => boolean;
  /** Writes at once what is not written yet, for the moments that cannot wait. */
  readonly flush: () => Promise<void>;
};

const PATH = childPath(childPath(undefined, ".kushi"), "tasks.json");
if (PATH !== taskStorePath) panic("the tasks file is not where the task store looks");

/** How often in a row a save starts over because the file changed again meanwhile. */
const SAVE_ATTEMPTS = 5;

const NOT_SAVED = "tasks-not-saved";

/** What the vault has at the tasks file's path. */
type FileRead =
  | { readonly _tag: "Read"; readonly file: TasksFile; readonly version: FileVersion }
  | { readonly _tag: "NoFile" }
  | { readonly _tag: "Off"; readonly off: TasksOff };

const readFile = async (vault: Vault): Promise<FileRead> =>
  match(await vault.readNote(PATH), {
    Ok: ({ value: { text, version } }): FileRead =>
      match(parseTasksFile(text), {
        Ok: ({ value: file }): FileRead => ({ _tag: "Read", file, version }),
        Err: ({ error }): FileRead => ({ _tag: "Off", off: error }),
      }),
    Err: ({ error }): FileRead =>
      match(error, {
        FileNotFound: (): FileRead => ({ _tag: "NoFile" }),
        NotUtf8: (): FileRead => ({
          _tag: "Off",
          off: new UnreadableTasksFile({ _tag: "NotJson" }),
        }),
        VaultAccessFailed: (): FileRead => ({ _tag: "Off", off: { _tag: "ReadFailed" } }),
      }),
  });

export const createTaskStore = (options: {
  readonly vault: Vault;
  readonly clock: Clock;
  readonly autosaves: AutosaveGroup;
  readonly notices: Notices;
}): TaskStore => {
  const { vault, clock, notices } = options;
  let shown: TasksShown = { file: emptyTasksFile, off: { _tag: "NotRead" } };
  /** The version of the file `shown` goes on from; undefined while there is none. */
  let base: FileVersion | undefined;
  /** The tasks with changes not written yet, as this device has them. */
  const unsaved = new Map<string, Task>();
  let saving: Promise<boolean> | undefined;
  const listeners = new Set<() => void>();

  const show = (next: TasksShown) => {
    shown = next;
    for (const listener of listeners) listener();
  };

  /** Whether changes may be made: they may wait for the first read, for nothing else. */
  const changeable = () => shown.off === undefined || shown.off._tag === "NotRead";

  /** Goes on from what was read, with the changes not written yet put into it. */
  const take = (read: FileRead) => {
    switch (read._tag) {
      case "Read":
        base = read.version;
        show({ file: reapplyTasks(read.file, [...unsaved.values()]), off: undefined });
        return;
      case "NoFile":
        base = undefined;
        // Gone while changes wait: all that is known here goes into the new file, not only those.
        show({
          file: reapplyTasks(unsaved.size > 0 && changeable() ? shown.file : emptyTasksFile, [
            ...unsaved.values(),
          ]),
          off: undefined,
        });
        return;
      case "Off":
        // Not readable for now: what was read before is still the best there is to go on from.
        if (read.off._tag === "ReadFailed" && shown.off === undefined) return;
        base = undefined;
        show({
          file:
            read.off._tag === "NewerTasksFile" ? (read.off.file ?? emptyTasksFile) : emptyTasksFile,
          off: read.off,
        });
    }
  };

  const read = async () => {
    // Read again when a save went on meanwhile: what was read may be from before it.
    for (;;) {
      await saving;
      const before = base;
      const now = await readFile(vault);
      if (saving !== undefined || before !== base) continue;
      const seen = shown.off === undefined && now._tag === "Read" ? now.version : undefined;
      if (seen !== undefined && base !== undefined && sameVersion(seen, base)) return;
      take(now);
      // The file can be written again: what waited for that is, soon.
      if (unsaved.size > 0 && shown.off === undefined) autosave.changed();
      return;
    }
  };

  /** Writes `text` over the file at `base`, or makes it when there was none. */
  const writeFile = async (text: string): Promise<"written" | "changed" | "failed"> => {
    if (base === undefined) {
      return match(await vault.createNote(PATH, text), {
        Ok: ({ value: { token } }) => {
          base = { token };
          return "written" as const;
        },
        Err: ({ error }) =>
          match(error, {
            AlreadyExists: () => "changed" as const,
            FileNotFound: () => "failed" as const,
            VaultAccessFailed: () => "failed" as const,
          }),
      });
    }
    return match(await vault.writeNote(PATH, text, base), {
      Ok: ({ value: { token } }) => {
        base = { token };
        return "written" as const;
      },
      Err: ({ error }) =>
        match(error, {
          ChangedOutside: () => "changed" as const,
          FileNotFound: () => "changed" as const,
          NoteTooLarge: () => "failed" as const,
          VaultAccessFailed: () => "failed" as const,
        }),
    });
  };

  /**
   * The one step that writes the file, never over a version not seen: a file
   * changed by something else is read again, the changes not written yet put
   * into it, and that is written. Says whether every change is in the file.
   */
  const save = async (): Promise<boolean> => {
    if (shown.off !== undefined) take(await readFile(vault));
    for (let attempt = 0; attempt < SAVE_ATTEMPTS && shown.off === undefined; attempt += 1) {
      if (unsaved.size === 0) return true;
      const written = new Map(unsaved);
      const outcome = await writeFile(writeTasksFile(shown.file));
      if (outcome === "failed") return false;
      if (outcome === "written") {
        // A task changed again during the write still has something to write.
        for (const [id, task] of written) if (unsaved.get(id) === task) unsaved.delete(id);
        return true;
      }
      take(await readFile(vault));
    }
    return unsaved.size === 0;
  };

  /** Lets go of the changes that could not be written (放棄修改). */
  const letGo = () => {
    notices.dismiss(NOT_SAVED);
    unsaved.clear();
    void tracked.flush().then(read);
  };

  const sayNotSaved = () =>
    notices.show({
      key: NOT_SAVED,
      tone: "danger",
      text: "任務的修改沒有存進去。",
      actions: [
        { label: "再試一次", run: () => void tracked.flush() },
        // Only a file that must not be written: any other failure may well pass.
        ...(shown.off === undefined ? [] : [{ label: "放棄修改", run: letGo }]),
      ],
    });

  const autosave = createAutosave({
    clock,
    write: async () => {
      saving = save();
      const saved = await saving;
      saving = undefined;
      if (saved) notices.dismiss(NOT_SAVED);
      else sayNotSaved();
      return saved;
    },
  });
  const tracked = options.autosaves.track(autosave);

  const stamp = (): ChangeStamp => ({ at: clock.now(), changeId: crypto.randomUUID() });

  /** Shows `file`, in which the task `id` changed, and has it written. */
  const changed = (id: string, file: TasksFile) => {
    const task = file.tasks.find((one) => one.id === id);
    if (task === undefined || file === shown.file) return;
    unsaved.set(id, task);
    show({ ...shown, file });
    autosave.changed();
  };

  return {
    getSnapshot: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    add: (raw, day) => {
      const title = cleanTitle(raw);
      if (title === undefined || !changeable()) return false;
      const id = `t-${crypto.randomUUID()}`;
      changed(id, addTask(shown.file, { id, title, day }, stamp()));
      return true;
    },
    change: (id, edit) => {
      if (!changeable()) return false;
      changed(id, changeTask(shown.file, id, edit, stamp()));
      return true;
    },
    flush: tracked.flush,
  };
};

/** The open vault's task store. The root route provides it along with the vault. */
export const TaskStoreContext = createContext<TaskStore | undefined>(undefined);

export const useTaskStore = (): TaskStore =>
  useContext(TaskStoreContext) ?? panic("useTaskStore outside an open vault");

/** What the task store shows now. */
export const useTasks = (): TasksShown => {
  const store = useTaskStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
};

/**
 * Brings the tasks up to date when the person comes back to Kushi or the
 * vault tells of a change made elsewhere, once they have been read at all.
 */
export const useTasksOnComingBack = (
  store: TaskStore | undefined,
  comingBack: ComingBack | undefined,
): void => {
  useEffect(() => {
    if (store === undefined || comingBack === undefined) return undefined;
    return comingBack.checkNote(async () => {
      if (store.getSnapshot().off?._tag !== "NotRead") await store.read();
    });
  }, [store, comingBack]);
};
