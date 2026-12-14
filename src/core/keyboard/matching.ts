import {
  type AppleBinding,
  type Binding,
  type CommandName,
  type Platform,
  type Shortcut,
  shortcuts,
  type Target,
} from "./shortcuts.ts";

/** The modifier keys held, by their names in DOM events (Meta is ⌘ or the Windows key). */
export type Modifiers = {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
};

/** What a shortcut is matched against: the fields of a DOM `KeyboardEvent` it needs. */
export type KeyPress = Modifiers & {
  readonly key: string;
  readonly code: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
};

/** A binding on one platform as the keys physically held: the command key resolved. */
export type Chord = Modifiers & { readonly target: Target };

/** The keys a binding is pressed with on a platform. */
export const chordOf = (binding: Binding | AppleBinding, platform: Platform): Chord => {
  const command = binding.command === true;
  const ctrl = "ctrl" in binding;
  return {
    metaKey: platform === "apple" && command,
    ctrlKey: platform === "apple" ? ctrl : command,
    altKey: binding.alt === true,
    shiftKey: binding.shift === true,
    target: "key" in binding ? { key: binding.key } : { code: binding.code },
  };
};

/** The bindings of a shortcut on a platform. */
export const bindingsOf = (
  shortcut: Shortcut,
  platform: Platform,
): readonly (Binding | AppleBinding)[] => shortcut.keys[platform];

const sameModifiers = (a: Modifiers, b: Modifiers): boolean =>
  a.metaKey === b.metaKey &&
  a.ctrlKey === b.ctrlKey &&
  a.altKey === b.altKey &&
  a.shiftKey === b.shiftKey;

/** The code of a target, a letter by the place it has on a QWERTY keyboard ("KeyW" for w). */
const codeOfTarget = (target: Target): string =>
  "key" in target ? `Key${target.key.toUpperCase()}` : target.code;

/** Whether two chords are the same keys held, a letter's key the same as its code. */
export const sameChord = (a: Chord, b: Chord): boolean =>
  sameModifiers(a, b) && codeOfTarget(a.target) === codeOfTarget(b.target);

const pressesTarget = (press: KeyPress, target: Target): boolean =>
  "key" in target ? press.key.toLowerCase() === target.key : press.code === target.code;

/**
 * Whether a key press belongs to an IME composition (docs/agents/editor-input.md):
 * a key an IME swallowed has keyCode 229. Such a key is the IME's, never a shortcut's.
 */
const isComposition = (press: KeyPress): boolean => press.isComposing || press.keyCode === 229;

/** Whether a key press is one of the bindings of a command on a platform. */
export const matches = (command: CommandName, press: KeyPress, platform: Platform): boolean =>
  !isComposition(press) &&
  bindingsOf(shortcuts[command], platform).some((binding) => {
    const chord = chordOf(binding, platform);
    return sameModifiers(press, chord) && pressesTarget(press, chord.target);
  });

/**
 * Whether only the command key is held, ⌘ on Apple platforms and Ctrl
 * elsewhere, for a click as much as a key press.
 */
export const isCommandKeyOnly = (held: Modifiers, platform: Platform): boolean =>
  sameModifiers(held, chordOf({ command: true, code: "" }, platform));
