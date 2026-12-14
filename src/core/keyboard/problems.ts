import { type BlockedKey, blockedKeys, type Level } from "./blocked-keys.ts";
import { bindingsOf, type Chord, chordOf, sameChord } from "./matching.ts";
import type { Platform, Scope, Shortcut } from "./shortcuts.ts";

const platforms: readonly Platform[] = ["apple", "other"];

const platformNames: Record<Platform, string> = {
  apple: "Apple platforms",
  other: "other platforms",
};

const levelNames: Record<Level, string> = {
  1: "a key the browser keeps",
  2: "a key the system takes",
  3: "a key a tool takes first",
};

const keyNames: Record<string, string> = {
  Backslash: "\\",
  Slash: "/",
  Backquote: "`",
  Space: "Space",
};

const keyNameOf = (chord: Chord): string => {
  if ("key" in chord.target) return chord.target.key.toUpperCase();
  const { code } = chord.target;
  return keyNames[code] ?? code.replace(/^(Key|Digit)/u, "");
};

/** A chord as the doc writes it: ⌃⌥⇧⌘ symbols on Apple platforms, names joined by + elsewhere. */
const nameOf = (chord: Chord, platform: Platform): string => {
  const key = keyNameOf(chord);
  if (platform === "apple") {
    const held = [
      chord.ctrlKey ? "⌃" : "",
      chord.altKey ? "⌥" : "",
      chord.shiftKey ? "⇧" : "",
      chord.metaKey ? "⌘" : "",
    ];
    return `${held.join("")}${key}`;
  }
  const held = [
    chord.ctrlKey ? "Ctrl" : undefined,
    chord.metaKey ? "Win" : undefined,
    chord.altKey ? "Alt" : undefined,
    chord.shiftKey ? "Shift" : undefined,
  ].filter((name) => name !== undefined);
  return [...held, key].join("+");
};

const scopeNameOf = (scope: Scope): string =>
  scope === "global"
    ? "every scope"
    : scope === "editor"
      ? "the editor"
      : `the ${scope.component} component`;

const isGlobal = (scope: Scope): boolean => scope === "global";

/** Whether shortcuts in two scopes can be pressed with the focus in one place. */
const overlap = (a: Scope, b: Scope): boolean =>
  isGlobal(a) ||
  isGlobal(b) ||
  (typeof a === "string" || typeof b === "string" ? a === b : a.component === b.component);

/** The narrower of two overlapping scopes, where a shared key would go to one of them. */
const narrower = (a: Scope, b: Scope): Scope => (isGlobal(a) ? b : a);

type Pressed = { readonly chord: Chord; readonly name: string };

const pressedOf = (shortcut: Shortcut, platform: Platform): readonly Pressed[] =>
  bindingsOf(shortcut, platform).map((binding) => {
    const chord = chordOf(binding, platform);
    return { chord, name: nameOf(chord, platform) };
  });

const blockerOf = (chord: Chord, platform: Platform): BlockedKey | undefined =>
  blockedKeys.find((blocked) => blocked.platform === platform && blocked.blocks(chord));

/** What is wrong with each binding on its own: a blocked key, or a missing command key. */
const bindingProblems = (command: string, shortcut: Shortcut): readonly string[] =>
  platforms.flatMap((platform) =>
    pressedOf(shortcut, platform).flatMap(({ chord, name }) => {
      const where = `${command}: ${name} on ${platformNames[platform]}`;
      const blocker = blockerOf(chord, platform);
      const blocked =
        blocker === undefined
          ? []
          : [
              `${where} is ${levelNames[blocker.level]} (level ${blocker.level}): ${blocker.reason}`,
            ];
      const commandKey = platform === "apple" ? chord.metaKey : chord.ctrlKey;
      const scope = shortcut.scope;
      const unmodified =
        typeof scope === "string" && !commandKey
          ? [
              `${where} needs the command key, as it works ${scope === "global" ? "everywhere" : "in the editor"}`,
            ]
          : [];
      return [...blocked, ...unmodified];
    }),
  );

/** Two commands on the same keys where the focus can be in both of their scopes. */
const collisions = (
  [a, first]: readonly [string, Shortcut],
  [b, second]: readonly [string, Shortcut],
): readonly string[] =>
  overlap(first.scope, second.scope)
    ? platforms.flatMap((platform) =>
        pressedOf(first, platform)
          .filter(({ chord }) =>
            pressedOf(second, platform).some((other) => sameChord(chord, other.chord)),
          )
          .map(
            ({ name }) =>
              `${a} and ${b}: both are ${name} on ${platformNames[platform]} in ${scopeNameOf(narrower(first.scope, second.scope))}`,
          ),
      )
    : [];

/**
 * Everything wrong with a set of shortcuts (docs/keyboard-shortcuts.md): keys
 * that cannot be used, global and editor shortcuts without the command key,
 * and two commands on the same keys. Each problem says which command, which
 * keys and why.
 */
export const problemsOf = (registry: Readonly<Record<string, Shortcut>>): readonly string[] => {
  const entries = Object.entries(registry);
  return [
    ...entries.flatMap(([command, shortcut]) => bindingProblems(command, shortcut)),
    ...entries.flatMap((entry, index) =>
      entries.slice(index + 1).flatMap((later) => collisions(entry, later)),
    ),
  ];
};
