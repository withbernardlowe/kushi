import { describe, expect, test } from "vitest";
import { markedPieces } from "../links/index.ts";
import { commandTitle, findCommands } from "./index.ts";

const titlesFound = (...args: Parameters<typeof findCommands>) =>
  findCommands(...args).map(({ command }) => commandTitle(command));

describe("findCommands", () => {
  test("with nothing typed, lists the commands given, in the order of the registry", () => {
    expect(titlesFound(["print", "toggleSidebar", "quickSwitcher"], "")).toEqual([
      "開合側欄",
      "快速切換…",
      "列印…",
    ]);
  });

  test("lists only the commands given, the ones that can run now", () => {
    expect(titlesFound(["print"], "")).toEqual(["列印…"]);
  });

  test("finds a command by part of its title, a term at a time, whatever the width or case", () => {
    expect(titlesFound(["toggleSidebar", "quickSwitcher", "print"], "側欄")).toEqual(["開合側欄"]);
    expect(titlesFound(["toggleSidebar", "quickSwitcher", "print"], "開 欄")).toEqual(["開合側欄"]);
    expect(titlesFound(["toggleSidebar", "quickSwitcher", "print"], "列印…")).toEqual(["列印…"]);
    expect(titlesFound(["toggleSidebar", "quickSwitcher", "print"], "排版")).toEqual([]);
  });

  test("lists a title that starts with what was typed first, then shorter titles", () => {
    // 快速切換… holds 切換 in its middle; a command named 切換… would start with it.
    expect(titlesFound(["toggleSidebar", "quickSwitcher"], "合")).toEqual(["開合側欄"]);
    expect(titlesFound(["toggleSidebar", "quickSwitcher"], "開")).toEqual(["開合側欄"]);
    expect(titlesFound(["quickSwitcher", "toggleSidebar"], "換")).toEqual(["快速切換…"]);
  });

  test("marks the characters of the title that matched", () => {
    const [found] = findCommands(["toggleSidebar"], "側欄");
    expect(markedPieces(commandTitle("toggleSidebar"), found?.titleMatches ?? [])).toEqual([
      { text: "開合", matched: false },
      { text: "側欄", matched: true },
    ]);
  });
});
