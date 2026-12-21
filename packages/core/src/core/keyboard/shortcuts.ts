/**
 * How a keyboard shortcut is written (docs/keyboard-shortcuts.md). The
 * shortcuts themselves are registered with their commands, in commands.ts.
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
