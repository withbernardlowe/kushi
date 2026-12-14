/**
 * The keyboard shortcuts of Kushi, all registered here (docs/keyboard-shortcuts.md).
 * Only commands are registered: arrows, Home, End, Enter, Escape and Tab
 * moving or confirming in a list or in text follow their component's own
 * pattern and stay with it.
 */

/** Apple platforms, where the command key is ⌘, and the others, where it is Ctrl. */
export type Platform = "apple" | "other";

export const platforms: readonly Platform[] = ["apple", "other"];

type Letter =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z";

/**
 * The key of a binding. A letter is matched by its `key`, so a Dvorak user
 * presses the letter on the keycap; anything else by its `code`, the place of
 * the key, as layouts and Shift change its character (Shift+\ is "|").
 */
export type Target =
  | { readonly key: Letter; readonly code?: never }
  | { readonly code: string; readonly key?: never };

type BindingWith<Ctrl> = Target & {
  /** The command key: ⌘ on Apple platforms, Ctrl elsewhere. */
  readonly command?: true;
  readonly shift?: true;
  /** Option on Apple platforms. */
  readonly alt?: true;
  readonly ctrl?: Ctrl;
};

/** One way to press a shortcut: a key and the modifiers held with it, no more. */
export type Binding = BindingWith<never>;

/** A binding on an Apple platform, where Ctrl is a modifier of its own. */
export type AppleBinding = BindingWith<true>;

/**
 * Where a shortcut works: everywhere, in the note's text, or while the focus
 * is in one component. A smaller scope wins over a larger one.
 */
/** The components that take keys while they have the focus. */
export type Component = "fileTree" | "menu";

export type Scope = "global" | "editor" | { readonly component: Component };

export type Shortcut = {
  readonly scope: Scope;
  readonly keys: { readonly apple: readonly AppleBinding[]; readonly other: readonly Binding[] };
};

/**
 * Every shortcut, by the name of its command. The names are the keys users
 * will customise shortcuts by, so a name once given is never changed.
 */
export const shortcuts = {
  toggleSidebar: {
    scope: "global",
    keys: {
      apple: [{ command: true, shift: true, code: "Backslash" }],
      other: [{ command: true, shift: true, code: "Backslash" }],
    },
  },
  quickSwitcher: {
    scope: "global",
    keys: { apple: [{ command: true, key: "o" }], other: [{ command: true, key: "o" }] },
  },
  // Kept for the shortcut list, which is not made yet.
  showShortcuts: {
    scope: "global",
    keys: { apple: [{ command: true, code: "Slash" }], other: [{ command: true, code: "Slash" }] },
  },
  undo: {
    scope: "editor",
    keys: { apple: [{ command: true, key: "z" }], other: [{ command: true, key: "z" }] },
  },
  redo: {
    scope: "editor",
    keys: {
      apple: [{ command: true, shift: true, key: "z" }],
      other: [
        { command: true, shift: true, key: "z" },
        { command: true, key: "y" },
      ],
    },
  },
  selectAll: {
    scope: "editor",
    keys: { apple: [{ command: true, key: "a" }], other: [{ command: true, key: "a" }] },
  },
  renameEntry: {
    scope: { component: "fileTree" },
    keys: { apple: [{ code: "F2" }], other: [{ code: "F2" }] },
  },
} as const satisfies Record<string, Shortcut>;

export type CommandName = keyof typeof shortcuts;
