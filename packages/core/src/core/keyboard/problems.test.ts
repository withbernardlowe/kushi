import { describe, expect, test } from "vitest";
import {
  commands,
  commandTitle,
  commandNames,
  problemsOf,
  type Shortcut,
  shortcutsOf,
} from "./index.ts";

const both = (keys: Shortcut["keys"]["other"]): Shortcut["keys"] => ({ apple: keys, other: keys });

describe("problemsOf", () => {
  test("finds no problem with Kushi's shortcuts", () => {
    expect(problemsOf(shortcutsOf(commands))).toEqual([]);
  });

  test("checks the command palette's shortcut too", () => {
    expect(Object.keys(shortcutsOf(commands))).toContain("commandPalette");
    expect(Object.keys(shortcutsOf(commands))).not.toContain("print");
  });

  test("gives every command a title of its own", () => {
    const titles = commandNames.map(commandTitle);
    expect(new Set(titles).size).toBe(titles.length);
  });

  test("refuses a key the browser keeps, saying why", () => {
    const closeTab: Shortcut = { scope: "global", keys: both([{ command: true, key: "w" }]) };
    expect(problemsOf({ closeTab })).toEqual([
      "closeTab: ⌘W on Apple platforms is a key the browser keeps (level 1): preventDefault() does not stop it",
      "closeTab: Ctrl+W on other platforms is a key the browser keeps (level 1): preventDefault() does not stop it",
    ]);
  });

  test("refuses keys the system or an IME takes, on the platform it takes them", () => {
    const hide: Shortcut = {
      scope: "global",
      keys: { apple: [{ command: true, key: "h" }], other: [{ command: true, key: "h" }] },
    };
    const switchInput: Shortcut = {
      scope: "global",
      keys: { apple: [{ command: true, key: "i" }], other: [{ command: true, code: "Space" }] },
    };
    expect(problemsOf({ hide, switchInput })).toEqual([
      "hide: ⌘H on Apple platforms is a key the system takes (level 2): it hides the app",
      "switchInput: Ctrl+Space on other platforms is a key the system takes (level 2): it switches the input method",
    ]);
  });

  test("refuses the IME's Shift keys off Apple platforms, Shift first or last", () => {
    const shiftThenCtrl: Shortcut = {
      scope: { component: "fileTree" },
      keys: { apple: [], other: [{ shift: true, code: "ControlLeft" }] },
    };
    expect(problemsOf({ shiftThenCtrl })).toEqual([
      "shiftThenCtrl: Shift+ControlLeft on other platforms is a key the system takes (level 2): the IME switches on Shift, Ctrl+Shift and Alt+Shift",
    ]);
  });

  test("lets a binding name its key by key or by code, not both", () => {
    const keyAndCode: Shortcut = {
      scope: "global",
      // @ts-expect-error A letter is matched by its key alone.
      keys: { apple: [{ command: true, key: "a", code: "KeyA" }], other: [] },
    };
    expect(keyAndCode.scope).toBe("global");
  });

  test("refuses a key a known tool takes first", () => {
    const fill: Shortcut = {
      scope: "global",
      keys: both([{ command: true, code: "Backslash" }]),
    };
    expect(problemsOf({ fill })).toContain(
      "fill: ⌘\\ on Apple platforms is a key a tool takes first (level 3): 1Password fills in",
    );
  });

  test("refuses two commands on the same keys in one scope", () => {
    const bold: Shortcut = { scope: "editor", keys: both([{ command: true, key: "b" }]) };
    const bookmark: Shortcut = { scope: "editor", keys: both([{ command: true, key: "b" }]) };
    expect(problemsOf({ bold, bookmark })).toEqual([
      "bold and bookmark: both are ⌘B on Apple platforms in the editor",
      "bold and bookmark: both are Ctrl+B on other platforms in the editor",
    ]);
  });

  test("refuses a key in any scope that a global shortcut has, as it would stop working there", () => {
    const search: Shortcut = { scope: "global", keys: both([{ command: true, key: "k" }]) };
    const link: Shortcut = { scope: "editor", keys: both([{ command: true, key: "k" }]) };
    expect(problemsOf({ search, link })).toEqual([
      "search and link: both are ⌘K on Apple platforms in the editor",
      "search and link: both are Ctrl+K on other platforms in the editor",
    ]);
  });

  test("lets two components use the same key, as the focus is in one of them", () => {
    const rename: Shortcut = { scope: { component: "fileTree" }, keys: both([{ code: "F2" }]) };
    const renameAgain: Shortcut = { scope: { component: "menu" }, keys: both([{ code: "F2" }]) };
    expect(problemsOf({ rename, renameAgain })).toEqual([]);
  });

  test("refuses global and editor shortcuts without the command key, and single keys outside components", () => {
    const outline: Shortcut = { scope: "editor", keys: both([{ alt: true, key: "o" }]) };
    const help: Shortcut = { scope: "global", keys: both([{ code: "F1" }]) };
    expect(problemsOf({ outline, help })).toEqual([
      "outline: ⌥O on Apple platforms needs the command key, as it works in the editor",
      "outline: Alt+O on other platforms needs the command key, as it works in the editor",
      "help: F1 on Apple platforms needs the command key, as it works everywhere",
      "help: F1 on other platforms needs the command key, as it works everywhere",
    ]);
  });
});
