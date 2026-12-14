import { type Chord, chordOf, sameChord } from "./matching.ts";
import { type AppleBinding, type Binding, type Platform, platforms } from "./shortcuts.ts";

/**
 * How a key is lost to Kushi: 1, the browser keeps it whatever the page does;
 * 2, the system or the IME takes it before the page sees it; 3, a tool or
 * extension many people run takes it first.
 */
export type Level = 1 | 2 | 3;

/** Keys no shortcut may use on a platform, and why. */
export type BlockedKey = {
  readonly level: Level;
  readonly platform: Platform;
  readonly reason: string;
  readonly blocks: (chord: Chord) => boolean;
};

type BindingsByPlatform = {
  readonly apple?: readonly AppleBinding[];
  readonly other?: readonly Binding[];
};

/** Blocks these bindings and no other keys, on the platforms they are given for. */
const blockedBindings = (
  level: Level,
  reason: string,
  keys: BindingsByPlatform,
): readonly BlockedKey[] =>
  platforms.flatMap((platform) => {
    const bindings = keys[platform];
    if (bindings === undefined) return [];
    const chords = bindings.map((binding) => chordOf(binding, platform));
    return [
      { level, platform, reason, blocks: (chord) => chords.some((c) => sameChord(c, chord)) },
    ];
  });

/** The same bindings on both platforms. */
const onBothPlatforms = (...bindings: readonly Binding[]): BindingsByPlatform => ({
  apple: bindings,
  other: bindings,
});

/**
 * Bindings written with the command key that mean the Ctrl key itself on both
 * platforms: ⌃ on Apple platforms, where the command key is ⌘.
 */
const withCtrlItself = (...bindings: readonly Binding[]): BindingsByPlatform => ({
  apple: bindings.map((binding) => {
    const { command: _, ...rest } = binding;
    return { ...rest, ctrl: true };
  }),
  other: bindings,
});

/**
 * The keys the doc lists under 不能用的鍵 (docs/keyboard-shortcuts.md). This
 * list is the one that counts: change the doc with it.
 */
export const blockedKeys: readonly BlockedKey[] = [
  // Level 1: the browser keeps these.
  ...blockedBindings(
    1,
    "preventDefault() does not stop it",
    onBothPlatforms(
      { command: true, key: "n" },
      { command: true, key: "t" },
      { command: true, key: "w" },
      { command: true, shift: true, key: "n" },
      { command: true, shift: true, key: "t" },
      { command: true, shift: true, key: "w" },
    ),
  ),
  ...blockedBindings(
    1,
    "preventDefault() does not stop it",
    withCtrlItself(
      { command: true, code: "Tab" },
      { command: true, shift: true, code: "Tab" },
      { command: true, code: "PageUp" },
      { command: true, code: "PageDown" },
    ),
  ),
  ...blockedBindings(1, "it quits the browser", { apple: [{ command: true, key: "q" }] }),

  // Level 2: macOS takes these.
  ...blockedBindings(2, "it opens Spotlight", { apple: [{ command: true, code: "Space" }] }),
  ...blockedBindings(2, "it switches apps", { apple: [{ command: true, code: "Tab" }] }),
  ...blockedBindings(2, "it switches windows", { apple: [{ command: true, code: "Backquote" }] }),
  ...blockedBindings(2, "it hides the app", { apple: [{ command: true, key: "h" }] }),
  ...blockedBindings(2, "it minimises the window", { apple: [{ command: true, key: "m" }] }),
  ...blockedBindings(2, "it takes a screenshot", {
    apple: [
      { command: true, shift: true, code: "Digit3" },
      { command: true, shift: true, code: "Digit4" },
      { command: true, shift: true, code: "Digit5" },
    ],
  }),
  {
    level: 2,
    platform: "apple",
    reason: "Mission Control moves between spaces with it",
    blocks: (chord) => chord.ctrlKey && (chord.target.code?.startsWith("Arrow") ?? false),
  },
  ...blockedBindings(2, "it switches the input method", { apple: [{ ctrl: true, code: "Space" }] }),
  ...blockedBindings(2, "it searches the Help menu", {
    apple: [{ command: true, shift: true, code: "Slash" }],
  }),

  // Level 2: Windows (and Linux, which follows it) takes these.
  {
    level: 2,
    platform: "other",
    reason: "the Windows key belongs to the system",
    blocks: (chord) => chord.metaKey,
  },
  ...blockedBindings(2, "it switches windows", { other: [{ alt: true, code: "Tab" }] }),
  ...blockedBindings(2, "it closes the window", { other: [{ alt: true, code: "F4" }] }),
  ...blockedBindings(2, "it opens the security screen", {
    other: [{ command: true, alt: true, code: "Delete" }],
  }),
  ...blockedBindings(2, "it switches the input method", {
    other: [{ command: true, code: "Space" }],
  }),
  {
    level: 2,
    platform: "other",
    reason: "the IME switches on Shift, Ctrl+Shift and Alt+Shift",
    blocks: (chord) => {
      const code = chord.target.code ?? "";
      return code.startsWith("Shift") || (chord.shiftKey && /^(Control|Alt)/u.test(code));
    },
  },
  ...blockedBindings(2, "it switches between full and half width", {
    other: [{ shift: true, code: "Space" }],
  }),

  // Level 3: tools that take keys before the page; add each one found.
  ...blockedBindings(
    3,
    "1Password fills in",
    onBothPlatforms({ command: true, code: "Backslash" }),
  ),
  ...blockedBindings(
    3,
    "1Password opens Quick Access",
    onBothPlatforms({ command: true, shift: true, code: "Space" }),
  ),
  ...blockedBindings(
    3,
    "Bitwarden fills in",
    withCtrlItself({ command: true, shift: true, key: "l" }),
  ),
];
