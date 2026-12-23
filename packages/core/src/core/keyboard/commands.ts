/**
 * The commands of Kushi, all registered here (命令 in GLOSSARY.md,
 * docs/keyboard-shortcuts.md): what the command palette lists and what the
 * shortcuts run. Only commands are registered: arrows, Home, End, Enter,
 * Escape and Tab moving or confirming in a list or in text follow their
 * component's own pattern and stay with it.
 *
 * What a command does, and whether it can be done now, is the app's: a
 * command is listed in the command palette and runs on its shortcut only
 * where the app gives it an action.
 */
import type { Shortcut } from "./shortcuts.ts";

export type Command = {
  /** What the command palette and the menus call it; ends in … when it asks for more first. */
  readonly title: string;
  /** Its keyboard shortcut; a command may have none. */
  readonly shortcut?: Shortcut;
};

/**
 * Every command, by its name, in the order the command palette lists them.
 * The names are the keys users will customise shortcuts by, so a name once
 * given is never changed.
 */
export const commands = {
  toggleSidebar: {
    title: "開合側欄",
    shortcut: {
      scope: "global",
      keys: {
        apple: [{ command: true, shift: true, code: "Backslash" }],
        other: [{ command: true, shift: true, code: "Backslash" }],
      },
    },
  },
  quickSwitcher: {
    title: "快速切換…",
    shortcut: {
      scope: "global",
      keys: { apple: [{ command: true, key: "o" }], other: [{ command: true, key: "o" }] },
    },
  },
  commandPalette: {
    title: "命令面板",
    shortcut: {
      scope: "global",
      keys: { apple: [{ command: true, key: "p" }], other: [{ command: true, key: "p" }] },
    },
  },
  // The sidebar's ＋ 新增筆記.
  newNote: { title: "新增筆記" },
  // 快速新增 (Quick Add): a box over whatever is on screen.
  newTask: {
    title: "新增任務",
    shortcut: {
      scope: "global",
      keys: {
        apple: [{ command: true, shift: true, key: "k" }],
        other: [{ command: true, shift: true, key: "k" }],
      },
    },
  },
  // The sidebar's 任務: opens the task page.
  tasks: { title: "任務" },
  // The vault menu's (筆記庫選單), in its order.
  offlineAccess: { title: "離線存取…" },
  activityLog: { title: "活動紀錄" },
  switchVault: { title: "切換筆記庫…" },
  markProblem: { title: "標記問題…" },
  toggleTheme: { title: "深色" },
  version: { title: "版本" },
  // The note open's, in the top bar's ⋯ (這篇筆記的選單).
  renameNote: { title: "改名" },
  moveNote: { title: "搬移到…" },
  // After the note's commands, last of what the palette lists (#291 story 23).
  print: { title: "列印…" },
  // Kept for the shortcut list, which is not made yet.
  showShortcuts: {
    title: "快速鍵清單",
    shortcut: {
      scope: "global",
      keys: {
        apple: [{ command: true, code: "Slash" }],
        other: [{ command: true, code: "Slash" }],
      },
    },
  },
  undo: {
    title: "復原",
    shortcut: {
      scope: "editor",
      keys: { apple: [{ command: true, key: "z" }], other: [{ command: true, key: "z" }] },
    },
  },
  redo: {
    title: "重做",
    shortcut: {
      scope: "editor",
      keys: {
        apple: [{ command: true, shift: true, key: "z" }],
        other: [
          { command: true, shift: true, key: "z" },
          { command: true, key: "y" },
        ],
      },
    },
  },
  selectAll: {
    title: "全選",
    shortcut: {
      scope: "editor",
      keys: { apple: [{ command: true, key: "a" }], other: [{ command: true, key: "a" }] },
    },
  },
  renameEntry: {
    title: "目錄樹：改名",
    shortcut: {
      scope: { component: "fileTree" },
      keys: { apple: [{ code: "F2" }], other: [{ code: "F2" }] },
    },
  },
  deleteEntry: {
    title: "目錄樹：刪除",
    shortcut: {
      scope: { component: "fileTree" },
      keys: { apple: [{ command: true, code: "Backspace" }], other: [{ code: "Delete" }] },
    },
  },
} as const satisfies Record<string, Command>;

export type CommandName = keyof typeof commands;

const registry: Readonly<Record<CommandName, Command>> = commands;

const isCommandName = (name: string): name is CommandName => Object.hasOwn(commands, name);

/** Every command's name, in the order of the registry. */
export const commandNames: readonly CommandName[] = Object.keys(commands).filter(isCommandName);

/** What a command is called (Command.title). */
export const commandTitle = (command: CommandName): string => registry[command].title;

/** A command's shortcut, undefined when it has none. */
export const shortcutOf = (command: CommandName): Shortcut | undefined =>
  registry[command].shortcut;

/** The shortcut of every command that has one, by command name. */
export const commandShortcuts: Readonly<Partial<Record<CommandName, Shortcut>>> =
  Object.fromEntries(
    commandNames.flatMap((command) => {
      const shortcut = shortcutOf(command);
      return shortcut === undefined ? [] : [[command, shortcut]];
    }),
  );
