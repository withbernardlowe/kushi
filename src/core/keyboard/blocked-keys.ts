import { type Chord, chordOf, sameChord } from "./matching.ts";
import type { AppleBinding, Binding, Platform } from "./shortcuts.ts";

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

type Keys = { readonly apple?: readonly AppleBinding[]; readonly other?: readonly Binding[] };

const platforms: readonly Platform[] = ["apple", "other"];

/** Blocks exactly these bindings, on the platforms they are given for. */
const exactly = (level: Level, reason: string, keys: Keys): readonly BlockedKey[] =>
  platforms.flatMap((platform) => {
    const bindings = keys[platform];
    if (bindings === undefined) return [];
    const chords = bindings.map((binding) => chordOf(binding, platform));
    return [
      { level, platform, reason, blocks: (chord) => chords.some((c) => sameChord(c, chord)) },
    ];
  });

/** The same bindings on both platforms. */
const both = (...bindings: readonly Binding[]): Keys => ({ apple: bindings, other: bindings });

/** Ctrl itself on both platforms: it is the command key off Apple platforms. */
const ctrlBoth = (...bindings: readonly Binding[]): Keys => ({
  apple: bindings.map((binding) => {
    const { command: _, ...rest } = binding;
    return { ...rest, ctrl: true };
  }),
  other: bindings,
});

const codeOf = (chord: Chord): string | undefined =>
  "code" in chord.target ? chord.target.code : undefined;

/**
 * The keys the doc lists under 不能用的鍵 (docs/keyboard-shortcuts.md). This
 * list is the one that counts: change the doc with it.
 */
export const blockedKeys: readonly BlockedKey[] = [
  // Level 1: the browser keeps these.
  ...exactly(
    1,
    "preventDefault() does not stop it",
    both(
      { command: true, key: "n" },
      { command: true, key: "t" },
      { command: true, key: "w" },
      { command: true, shift: true, key: "n" },
      { command: true, shift: true, key: "t" },
      { command: true, shift: true, key: "w" },
    ),
  ),
  ...exactly(
    1,
    "preventDefault() does not stop it",
    ctrlBoth(
      { command: true, code: "Tab" },
      { command: true, shift: true, code: "Tab" },
      { command: true, code: "PageUp" },
      { command: true, code: "PageDown" },
    ),
  ),
  ...exactly(1, "it quits the browser", { apple: [{ command: true, key: "q" }] }),

  // Level 2: macOS takes these.
  ...exactly(2, "it opens Spotlight", { apple: [{ command: true, code: "Space" }] }),
  ...exactly(2, "it switches apps", { apple: [{ command: true, code: "Tab" }] }),
  ...exactly(2, "it switches windows", { apple: [{ command: true, code: "Backquote" }] }),
  ...exactly(2, "it hides the app", { apple: [{ command: true, key: "h" }] }),
  ...exactly(2, "it minimises the window", { apple: [{ command: true, key: "m" }] }),
  ...exactly(2, "it takes a screenshot", {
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
    blocks: (chord) => chord.ctrlKey && (codeOf(chord)?.startsWith("Arrow") ?? false),
  },
  ...exactly(2, "it switches the input method", { apple: [{ ctrl: true, code: "Space" }] }),
  ...exactly(2, "it searches the Help menu", {
    apple: [{ command: true, shift: true, code: "Slash" }],
  }),

  // Level 2: Windows (and Linux, which follows it) takes these.
  {
    level: 2,
    platform: "other",
    reason: "the Windows key belongs to the system",
    blocks: (chord) => chord.metaKey,
  },
  ...exactly(2, "it switches windows", { other: [{ alt: true, code: "Tab" }] }),
  ...exactly(2, "it closes the window", { other: [{ alt: true, code: "F4" }] }),
  ...exactly(2, "it opens the security screen", {
    other: [{ command: true, alt: true, code: "Delete" }],
  }),
  ...exactly(2, "it switches the input method", { other: [{ command: true, code: "Space" }] }),
  {
    level: 2,
    platform: "other",
    reason: "the IME switches on Shift, Ctrl+Shift and Alt+Shift",
    blocks: (chord) => codeOf(chord)?.startsWith("Shift") ?? false,
  },
  ...exactly(2, "it switches between full and half width", {
    other: [{ shift: true, code: "Space" }],
  }),

  // Level 3: tools that take keys before the page; add each one found.
  ...exactly(3, "1Password fills in", both({ command: true, code: "Backslash" })),
  ...exactly(
    3,
    "1Password opens Quick Access",
    both({ command: true, shift: true, code: "Space" }),
  ),
  ...exactly(3, "Bitwarden fills in", ctrlBoth({ command: true, shift: true, key: "l" })),
];
