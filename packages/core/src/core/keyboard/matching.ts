import { type CommandName, shortcutOf } from "./commands.ts";
import type { AppleBinding, Platform, Target } from "./shortcuts.ts";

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
export const chordOf = (binding: AppleBinding, platform: Platform): Chord => {
  const command = binding.command === true;
  const ctrl = binding.ctrl === true;
  return {
    metaKey: platform === "apple" && command,
    ctrlKey: platform === "apple" ? ctrl : command,
    altKey: binding.alt === true,
    shiftKey: binding.shift === true,
    target: binding.key === undefined ? { code: binding.code } : { key: binding.key },
  };
};

const sameModifiers = (a: Modifiers, b: Modifiers): boolean =>
  a.metaKey === b.metaKey &&
  a.ctrlKey === b.ctrlKey &&
  a.altKey === b.altKey &&
  a.shiftKey === b.shiftKey;

/** The code of a target, a letter by the place it has on a QWERTY keyboard ("KeyW" for w). */
const codeOfTarget = (target: Target): string =>
  target.key === undefined ? target.code : `Key${target.key.toUpperCase()}`;

/** Whether two chords are the same keys held, a letter's key the same as its code. */
export const sameChord = (a: Chord, b: Chord): boolean =>
  sameModifiers(a, b) && codeOfTarget(a.target) === codeOfTarget(b.target);

const pressesTarget = (press: KeyPress, target: Target): boolean =>
  target.key === undefined ? press.code === target.code : press.key.toLowerCase() === target.key;

/**
 * Whether a key press belongs to an IME composition (docs/agents/editor-input.md):
 * a key an IME swallowed has keyCode 229. Such a key is the IME's, never a shortcut's.
 */
export const isComposition = (press: Pick<KeyPress, "isComposing" | "keyCode">): boolean =>
  press.isComposing || press.keyCode === 229;

/** Whether a key press is one of the bindings of a command on a platform. */
export const matches = (command: CommandName, press: KeyPress, platform: Platform): boolean =>
  !isComposition(press) &&
  (shortcutOf(command)?.keys[platform] ?? []).some((binding) => {
    const chord = chordOf(binding, platform);
    return sameModifiers(press, chord) && pressesTarget(press, chord.target);
  });

/** Whether the command key is held: ⌘ on Apple platforms, Ctrl elsewhere. */
export const holdsCommandKey = (held: Modifiers, platform: Platform): boolean =>
  platform === "apple" ? held.metaKey : held.ctrlKey;

/** Whether the command key is held and no other modifier, for a click as much as a key press. */
export const isCommandKeyOnly = (held: Modifiers, platform: Platform): boolean =>
  held.metaKey === (platform === "apple") &&
  held.ctrlKey === (platform === "other") &&
  !held.altKey &&
  !held.shiftKey;
