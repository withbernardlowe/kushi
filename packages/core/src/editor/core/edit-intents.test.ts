import { describe, expect, test } from "vitest";
import {
  applyEditIntent,
  caret,
  type EditIntent,
  createState,
  type EditorState,
  indentsItems,
  type Selection,
  selectAll,
  selectedText,
  serializeNoteText,
} from "./index.ts";

/**
 * Builds a state from text with `|` marking the caret, or `[` and `]` marking
 * a selection from anchor `[` to focus `]`.
 */
const stateOf = (marked: string): EditorState => {
  const text = marked.replace(/[|[\]]/g, "");
  const positionOf = (index: number) => {
    const before = marked.slice(0, index).replace(/[|[\]]/g, "");
    const lines = before.split("\n");
    return { line: lines.length - 1, column: (lines.at(-1) ?? "").replace(/\r$/, "").length };
  };
  const bar = marked.indexOf("|");
  const selection: Selection =
    bar !== -1
      ? caret(positionOf(bar).line, positionOf(bar).column)
      : { anchor: positionOf(marked.indexOf("[")), focus: positionOf(marked.indexOf("]")) };
  return createState(text, selection);
};

/** Renders a state back into the marked form `stateOf` reads, with `|` for a caret. */
const marked = (state: EditorState): string => {
  const { anchor, focus } = state.selection;
  const lines = state.note.lines.map((line) => line.text);
  const mark = (line: number, column: number, sign: string) => {
    const text = lines[line] ?? "";
    lines[line] = text.slice(0, column) + sign + text.slice(column);
  };
  if (anchor.line === focus.line && anchor.column === focus.column) {
    mark(anchor.line, anchor.column, "|");
  } else {
    // Mark the later one first so the earlier column stays valid.
    const anchorFirst =
      anchor.line < focus.line || (anchor.line === focus.line && anchor.column < focus.column);
    if (anchorFirst) {
      mark(focus.line, focus.column, "]");
      mark(anchor.line, anchor.column, "[");
    } else {
      mark(anchor.line, anchor.column, "[");
      mark(focus.line, focus.column, "]");
    }
  }
  return lines.map((text, i) => text + (state.note.lines[i]?.ending ?? "")).join("");
};

const run = (before: string, ...intents: EditIntent[]): string =>
  marked(intents.reduce((state, intent) => applyEditIntent(state, intent).state, stateOf(before)));

describe("typing", () => {
  test("inserts text at the caret and moves the caret after it", () => {
    expect(run("ab|c", { _tag: "InsertText", text: "XY" })).toBe("abXY|c");
  });

  test("replaces the selection with the typed text", () => {
    expect(run("a[bc]d", { _tag: "InsertText", text: "中" })).toBe("a中|d");
    expect(run("a]bc[d", { _tag: "InsertText", text: "中" })).toBe("a中|d");
  });

  test("replaces a selection that spans lines", () => {
    expect(run("on[e\ntwo\nthr]ee", { _tag: "InsertText", text: "-" })).toBe("on-|ee");
  });

  test("splits pasted text into lines, using the note's own line ending", () => {
    expect(run("a|b\r\nc", { _tag: "InsertText", text: "1\n\n2\r\n3" })).toBe(
      "a1\r\n\r\n2\r\n3|b\r\nc",
    );
    expect(run("a|b", { _tag: "InsertText", text: "1\r\n2" })).toBe("a1\n2|b");
  });
});

describe("the selected text", () => {
  test("is the raw text between the selection's ends, Markdown and line endings included", () => {
    expect(selectedText(stateOf("x**[b**\r\n\r\n# c]d"))).toBe("b**\r\n\r\n# c");
    expect(selectedText(stateOf("x]**b**\n[y"))).toBe("**b**\n");
  });

  test("is empty for a caret", () => {
    expect(selectedText(stateOf("ab|c"))).toBe("");
  });
});

describe("line breaks", () => {
  test("Enter inserts one newline: a line break, not a new paragraph", () => {
    const { state } = applyEditIntent(stateOf("ab|cd"), { _tag: "InsertLineBreak" });
    expect(serializeNoteText(state.note)).toBe("ab\ncd");
    expect(marked(state)).toBe("ab\n|cd");
  });

  test("keeps the note's CRLF endings and its missing final newline", () => {
    expect(run("a\r\nb|", { _tag: "InsertLineBreak" })).toBe("a\r\nb\r\n|");
  });

  test("Enter twice leaves an empty line between the two halves", () => {
    expect(run("ab|cd", { _tag: "InsertLineBreak" }, { _tag: "InsertLineBreak" })).toBe(
      "ab\n\n|cd",
    );
  });
});

describe("Enter in a list", () => {
  const enter: EditIntent = { _tag: "InsertLineBreak" };

  test("starts a new item at the same level with the same marker", () => {
    expect(run("- 一|", enter)).toBe("- 一\n- |");
    expect(run("  * 二|", enter)).toBe("  * 二\n  * |");
    expect(run("\t+ 三|", enter)).toBe("\t+ 三\n\t+ |");
  });

  test("moves the text after the caret into the new item", () => {
    expect(run("- 前面|後面\n下一行", enter)).toBe("- 前面\n- |後面\n下一行");
  });

  test("numbers a new ordered item one more than the item above, leaving other lines alone", () => {
    expect(run("1. 一|\n2. 二", enter)).toBe("1. 一\n2. |\n2. 二");
    expect(run("  9) 九|", enter)).toBe("  9) 九\n  10) |");
  });

  test("on an empty item removes the marker, leaving the list", () => {
    expect(run("- 一\n- |", enter)).toBe("- 一\n|");
    expect(run("- 一\n    1. |\n下一行", enter)).toBe("- 一\n|\n下一行");
    expect(run("- 一\n|- ", enter)).toBe("- 一\n|");
  });

  test("before an item's marker just pushes the item down a line", () => {
    expect(run("|- 一", enter)).toBe("\n|- 一");
    expect(run("  |- 一", enter)).toBe("  \n|- 一");
  });

  test("on a line that continues an item starts the item's next sibling", () => {
    expect(run("- 一\n  - 二\n    續|", enter)).toBe("- 一\n  - 二\n    續\n  - |");
    expect(run("1. 一\n   續|", enter)).toBe("1. 一\n   續\n2. |");
    expect(run("- 一\n\n  第二段|", enter)).toBe("- 一\n\n  第二段\n- |");
    expect(run("- 一\n正文\n  縮排的正文|", enter)).toBe("- 一\n正文\n  縮排的正文\n|");
  });

  test("with a selection replaces it, then continues the item", () => {
    expect(run("- 一[二\n- 三]四", enter)).toBe("- 一\n- |四");
  });

  test("outside a list is just a newline", () => {
    expect(run("正文|", enter)).toBe("正文\n|");
    expect(run("-|", enter)).toBe("-\n|");
    expect(run("  縮排的延續行|", enter)).toBe("  縮排的延續行\n|");
  });
});

describe("Shift+Enter in a list", () => {
  const shiftEnter: EditIntent = { _tag: "InsertBreakInItem" };

  test("breaks the line inside the item, indenting the new line to the item's text", () => {
    expect(run("- 一|二", shiftEnter)).toBe("- 一\n  |二");
    expect(run("\t10. 十|", shiftEnter)).toBe("\t10. 十\n\t    |");
  });

  test("on a line that already continues an item keeps its indent", () => {
    expect(run("- 一\n  二|", shiftEnter)).toBe("- 一\n  二\n  |");
  });

  test("outside a list, or before an item's text, is just a newline", () => {
    expect(run("正文|", shiftEnter)).toBe("正文\n|");
    expect(run("|- 一", shiftEnter)).toBe("\n|- 一");
  });
});

describe("Tab and Shift+Tab in a list", () => {
  const indent: EditIntent = { _tag: "IndentItem" };
  const outdent: EditIntent = { _tag: "OutdentItem" };

  test("Tab indents an item by two spaces when the note has no indented items", () => {
    expect(run("- 一\n- 二|", indent)).toBe("- 一\n  - 二|");
  });

  test("Tab indents by the unit the note's items already use", () => {
    expect(run("- 一\n    - 二\n- 三|", indent)).toBe("- 一\n    - 二\n    - 三|");
    expect(run("- 一\n\t- 二\n- |三", indent)).toBe("- 一\n\t- 二\n\t- |三");
  });

  test("Shift+Tab takes one level of indent away", () => {
    expect(run("- 一\n    - 二|", outdent)).toBe("- 一\n- 二|");
    expect(run("- 一\n\t\t- 二|", outdent)).toBe("- 一\n\t- 二|");
    expect(run("  - |一", outdent)).toBe("- |一");
  });

  test("Shift+Tab on a top-level item changes nothing", () => {
    expect(run("- 一|", outdent)).toBe("- 一|");
  });

  test("indents every item the selection touches, and the lines that continue them", () => {
    expect(run("正文\n- [一\n  續\n- 二]", indent)).toBe("正文\n  - [一\n    續\n  - 二]");
  });

  test("does nothing outside a list, where Tab is left to the browser", () => {
    expect(run("正文|", indent)).toBe("正文|");
    expect(run("  縮排的正文|", outdent)).toBe("  縮排的正文|");
    expect(indentsItems(stateOf("正文|"))).toBe(false);
    expect(indentsItems(stateOf("[正文\n- 一]"))).toBe(true);
    expect(indentsItems(stateOf("- 一|"))).toBe(true);
  });
});

describe("task lines", () => {
  const enter: EditIntent = { _tag: "InsertLineBreak" };
  const toggle = (line: number): EditIntent => ({ _tag: "ToggleTask", line });

  /**
   * Like `run`, for text with boxes, whose `[` and `]` `stateOf` would read
   * as a selection: `|` marks the caret, and each `☐` (`☒`, `⊟`) in the text
   * and the result stands for `[ ]` (`[x]`, `[-]`).
   */
  /**
   * Each box as the tests write it, as one character standing in for it in
   * the marked text, and as it is in the note.
   */
  const BOXES = [
    ["☐", "\0", "[ ]"],
    ["☒", "\u0001", "[x]"],
    ["⊟", "\u0002", "[-]"],
  ] as const;
  const runTasks = (before: string, ...intents: EditIntent[]): string => {
    const swapped = (text: string, from: 0 | 1 | 2, to: 0 | 1 | 2) =>
      BOXES.reduce((swapping, box) => swapping.replaceAll(box[from], box[to]), text);
    const state = stateOf(swapped(before, 0, 1));
    const unboxed = (text: string) => swapped(text, 1, 2);
    // Each box is one character in the marked text and three in the note, so shift columns past it.
    const boxedColumn = (line: number, column: number) => {
      const text = state.note.lines[line]?.text ?? "";
      return unboxed(text.slice(0, column)).length;
    };
    const { anchor, focus } = state.selection;
    const boxed = createState(
      state.note.lines.map((line) => unboxed(line.text) + line.ending).join(""),
      {
        anchor: { line: anchor.line, column: boxedColumn(anchor.line, anchor.column) },
        focus: { line: focus.line, column: boxedColumn(focus.line, focus.column) },
      },
    );
    const after = intents.reduce((s, intent) => applyEditIntent(s, intent).state, boxed);
    const { line, column } = after.selection.focus;
    const lines = after.note.lines.map((l) => l.text);
    const text = lines[line] ?? "";
    lines[line] = `${text.slice(0, column)}|${text.slice(column)}`;
    const withCaret = lines.map((l, i) => l + (after.note.lines[i]?.ending ?? "")).join("");
    return swapped(withCaret, 2, 0);
  };

  test("toggling a task swaps the one character in its box, leaving the caret where it was", () => {
    expect(runTasks("正文|\n- ☐ 一", toggle(1))).toBe("正文|\n- ☒ 一");
    expect(runTasks("- ☒ 一\n正|文", toggle(0))).toBe("- ☐ 一\n正|文");
    expect(runTasks("- ☒ 一|", toggle(0))).toBe("- ☐ 一|");
    const upper = applyEditIntent(createState("  1. [X] 一", caret(0, 3)), toggle(0)).state;
    expect(serializeNoteText(upper.note)).toBe("  1. [ ] 一");
    expect(upper.selection).toEqual(caret(0, 3));
  });

  test("toggling a cancelled task opens it again, leaving the caret where it was", () => {
    expect(runTasks("- ⊟ 一\n正|文", toggle(0))).toBe("- ☐ 一\n正|文");
    expect(runTasks("- ⊟ 一|", toggle(0))).toBe("- ☐ 一|");
    expect(runTasks("> - ⊟ 一|", toggle(0))).toBe("> - ☐ 一|");
    expect(runTasks("- ☐ 一\n  - ⊟ 二|", toggle(1))).toBe("- ☐ 一\n  - ☐ 二|");
  });

  test("toggling keeps a selection as it is", () => {
    const selection = { anchor: { line: 0, column: 1 }, focus: { line: 1, column: 4 } };
    const after = applyEditIntent(createState("正文\n- [ ] 一", selection), toggle(1)).state;
    expect(serializeNoteText(after.note)).toBe("正文\n- [x] 一");
    expect(after.selection).toEqual(selection);
  });

  test("toggling reports only the task's line as changed", () => {
    expect(applyEditIntent(createState("正文\n- [ ] 一\n下"), toggle(1)).change).toEqual({
      from: 1,
      removed: 1,
      inserted: 1,
    });
  });

  test("toggling a line that is not a task changes nothing", () => {
    expect(runTasks("- 一|", toggle(0))).toBe("- 一|");
    expect(runTasks("```\n- ☐ 一|\n```", toggle(1))).toBe("```\n- ☐ 一|\n```");
  });

  test("Enter on a task starts an unchecked task at the same level", () => {
    expect(runTasks("- ☒ 一|", enter)).toBe("- ☒ 一\n- ☐ |");
    expect(runTasks("  * ☐ 二|", enter)).toBe("  * ☐ 二\n  * ☐ |");
    expect(runTasks("1. ☐ 一|", enter)).toBe("1. ☐ 一\n2. ☐ |");
    expect(runTasks("- ☐ 前|後", enter)).toBe("- ☐ 前\n- ☐ |後");
  });

  test("Enter on a cancelled task starts an open task", () => {
    expect(runTasks("- ⊟ 一|", enter)).toBe("- ⊟ 一\n- ☐ |");
    expect(runTasks("> - ⊟ 一|", enter)).toBe("> - ⊟ 一\n> - ☐ |");
  });

  test("Enter on an empty task removes its marks, leaving the list", () => {
    expect(runTasks("- ☐ 一\n- ☐ |", enter)).toBe("- ☐ 一\n|");
    expect(runTasks("- ☐ 一\n- ☒|", enter)).toBe("- ☐ 一\n|");
  });

  test("Enter on a line that continues a task starts the next task", () => {
    expect(runTasks("- ☒ 一\n  續|", enter)).toBe("- ☒ 一\n  續\n- ☐ |");
  });

  test("Shift+Enter breaks the line inside the task, indented like a list item's continuation", () => {
    expect(runTasks("- ☐ 一|", { _tag: "InsertBreakInItem" })).toBe("- ☐ 一\n  |");
  });

  test("in a quote, toggling and Enter work after the >", () => {
    expect(runTasks("> - ☐ 一|", toggle(0))).toBe("> - ☒ 一|");
    expect(runTasks("> - ☒ 一|", enter)).toBe("> - ☒ 一\n> - ☐ |");
    expect(runTasks("> - ☐ 一\n> - ☐ |", enter)).toBe("> - ☐ 一\n> |");
  });

  test("Tab and Shift+Tab indent and outdent tasks like list items", () => {
    expect(runTasks("- ☐ 一\n- ☐ 二|", { _tag: "IndentItem" })).toBe("- ☐ 一\n  - ☐ 二|");
    expect(runTasks("- ☐ 一\n  - ☐ 二|", { _tag: "OutdentItem" })).toBe("- ☐ 一\n- ☐ 二|");
    expect(indentsItems(createState("- [ ] 一"))).toBe(true);
  });
});

describe("Enter in a quote", () => {
  const enter: EditIntent = { _tag: "InsertLineBreak" };

  test("starts the next line in the quote, as many levels deep", () => {
    expect(run("> 一|", enter)).toBe("> 一\n> |");
    expect(run("> > 二|", enter)).toBe("> > 二\n> > |");
    expect(run(">> 二|", enter)).toBe(">> 二\n>> |");
    expect(run("> 前面|後面", enter)).toBe("> 前面\n> |後面");
  });

  test("on an empty quote line leaves the quote", () => {
    expect(run("> 一\n> |", enter)).toBe("> 一\n|");
    expect(run("> 一\n>|", enter)).toBe("> 一\n|");
    expect(run("> > 二\n> > |", enter)).toBe("> > 二\n|");
  });

  test("before the quote's text just pushes the line down", () => {
    expect(run("|> 一", enter)).toBe("\n|> 一");
  });

  test("in a list item inside a quote continues both", () => {
    expect(run("> - 一|", enter)).toBe("> - 一\n> - |");
    expect(run("> 1. 一|", enter)).toBe("> 1. 一\n> 2. |");
  });

  test("on an empty list item inside a quote leaves the list but stays in the quote", () => {
    expect(run("> - 一\n> - |", enter)).toBe("> - 一\n> |");
  });
});

describe("Shift+Enter and Tab in a quote", () => {
  test("Shift+Enter breaks a list item inside the quote, lining its text up", () => {
    expect(run("> - 一|二", { _tag: "InsertBreakInItem" })).toBe("> - 一\n>   |二");
  });

  test("Shift+Enter on a quote line outside a list item is a plain newline, as anywhere else", () => {
    expect(run("> 一|二", { _tag: "InsertBreakInItem" })).toBe("> 一\n|二");
  });

  test("Tab and Shift+Tab indent a list item inside the quote, after its >", () => {
    expect(run("> - 一\n> - 二|", { _tag: "IndentItem" })).toBe("> - 一\n>   - 二|");
    expect(run("> - 一\n>   - 二|", { _tag: "OutdentItem" })).toBe("> - 一\n> - 二|");
    expect(indentsItems(stateOf("> 一|"))).toBe(false);
  });
});

describe("list intents in a code block", () => {
  const block = (line: string) => `\`\`\`\n${line}\n\`\`\``;

  test("Enter and Shift+Enter are just a newline", () => {
    expect(run(block("- 一|"), { _tag: "InsertLineBreak" })).toBe(block("- 一\n|"));
    expect(run(block("- |"), { _tag: "InsertLineBreak" })).toBe(block("- \n|"));
    expect(run(block("- 一|"), { _tag: "InsertBreakInItem" })).toBe(block("- 一\n|"));
  });

  test("Tab leaves the lines alone and to the browser", () => {
    expect(run(block("- 一|"), { _tag: "IndentItem" })).toBe(block("- 一|"));
    expect(indentsItems(stateOf(block("- 一|")))).toBe(false);
  });

  test("an item inside a code block is not the item a line below it continues", () => {
    expect(run("```\n- 一\n```\n  續|", { _tag: "InsertLineBreak" })).toBe(
      "```\n- 一\n```\n  續\n|",
    );
  });
});

describe("list intents in frontmatter", () => {
  const frontmatter = (line: string) => `---\ntags:\n${line}\n---`;

  test("Enter is just a newline and Tab is left to the browser: a YAML list is no Markdown list", () => {
    expect(run(frontmatter("  - 日記|"), { _tag: "InsertLineBreak" })).toBe(
      frontmatter("  - 日記\n|"),
    );
    expect(indentsItems(stateOf(frontmatter("  - 日記|")))).toBe(false);
  });
});

describe("deleting", () => {
  test("Backspace deletes the character before the caret", () => {
    expect(run("ab|c", { _tag: "DeleteBackward" })).toBe("a|c");
  });

  test("Delete deletes the character after the caret", () => {
    expect(run("ab|cd", { _tag: "DeleteForward" })).toBe("ab|d");
  });

  test("Backspace and Delete remove a whole emoji or combined character", () => {
    expect(run("a👩‍👩‍👧|b", { _tag: "DeleteBackward" })).toBe("a|b");
    expect(run("a|éb", { _tag: "DeleteForward" })).toBe("a|b");
    expect(run("🇹🇼🇯🇵|", { _tag: "DeleteBackward" })).toBe("🇹🇼|");
  });

  test("Backspace at the start of a line joins it to the line above", () => {
    expect(run("one\r\n|two\nthree", { _tag: "DeleteBackward" })).toBe("one|two\nthree");
  });

  test("Delete at the end of a line joins the next line to it", () => {
    expect(run("one|\ntwo", { _tag: "DeleteForward" })).toBe("one|two");
  });

  test("does nothing at the very start or end of the note", () => {
    expect(run("|ab", { _tag: "DeleteBackward" })).toBe("|ab");
    expect(run("ab|", { _tag: "DeleteForward" })).toBe("ab|");
  });

  test("Backspace or Delete with a selection deletes just the selection", () => {
    expect(run("a[b\nc]d", { _tag: "DeleteBackward" })).toBe("a|d");
    expect(run("a[bc]d", { _tag: "DeleteForward" })).toBe("a|d");
    expect(run("a[bc]d", { _tag: "DeleteSelection" })).toBe("a|d");
  });
});

describe("the change an edit reports", () => {
  test("names the lines it replaced and how many took their place", () => {
    expect(applyEditIntent(stateOf("0\n1|\n2"), { _tag: "InsertText", text: "x" }).change).toEqual({
      from: 1,
      removed: 1,
      inserted: 1,
    });
    expect(applyEditIntent(stateOf("0\n1|\n2"), { _tag: "InsertLineBreak" }).change).toEqual({
      from: 1,
      removed: 1,
      inserted: 2,
    });
    expect(applyEditIntent(stateOf("0\n|1\n2"), { _tag: "DeleteBackward" }).change).toEqual({
      from: 0,
      removed: 2,
      inserted: 1,
    });
  });

  test("reports no lines when nothing changed", () => {
    expect(applyEditIntent(stateOf("|a"), { _tag: "DeleteBackward" }).change).toEqual({
      from: 0,
      removed: 0,
      inserted: 0,
    });
  });
});

describe("selecting all", () => {
  test("selects the whole note, from its start to the end of its last line", () => {
    const state = selectAll(stateOf("# 標題\r\n\nab|c\n"));
    expect(state.selection).toEqual({
      anchor: { line: 0, column: 0 },
      focus: { line: 3, column: 0 },
    });
    expect(selectedText(state)).toBe("# 標題\r\n\nabc\n");
    expect(selectAll(stateOf("一|行")).selection).toEqual({
      anchor: { line: 0, column: 0 },
      focus: { line: 0, column: 2 },
    });
  });
});

describe("pasting", () => {
  const paste = (text: string): EditIntent => ({ _tag: "Paste", text });

  test("a URL pasted over selected text links that text to it", () => {
    expect(run("讀[這篇]文章", paste("https://example.com/a?b=1"))).toBe(
      "讀[這篇](https://example.com/a?b=1)|文章",
    );
    // A backward selection, and whitespace around the copied URL.
    expect(run("a]text[b", paste("  http://x.org/\n"))).toBe("a[text](http://x.org/)|b");
  });

  test("a URL pasted at a caret is pasted as it is", () => {
    expect(run("見|。", paste("https://example.com"))).toBe("見https://example.com|。");
  });

  test("anything but a single URL replaces the selection as typed text", () => {
    expect(run("[a]", paste("not a url"))).toBe("not a url|");
    expect(run("[a]", paste("https://a.com https://b.com"))).toBe("https://a.com https://b.com|");
    expect(run("[a]", paste("https://a.com\nhttps://b.com"))).toBe("https://a.com\nhttps://b.com|");
    expect(run("[a]", paste("ftp://a.com"))).toBe("ftp://a.com|");
    expect(run("[a]", paste("https://"))).toBe("https://|");
  });

  test("in a code block a URL is pasted as it is: code is not Markdown", () => {
    expect(run("```\n[a]\n```", paste("https://example.com"))).toBe(
      "```\nhttps://example.com|\n```",
    );
    // An unclosed ``` is no code block, so the paste links as usual.
    expect(run("```\n[a]", paste("https://example.com"))).toBe("```\n[a](https://example.com)|");
  });

  test("a selection across lines is replaced, not linked: a link stays on one line", () => {
    expect(run("a[b\nc]d", paste("https://example.com"))).toBe("ahttps://example.com|d");
  });

  test("a URL whose parentheses do not balance is written in angle brackets", () => {
    expect(run("[a]", paste("https://x.org/a_(b)"))).toBe("[a](https://x.org/a_(b))|");
    expect(run("[a]", paste("https://x.org/a)"))).toBe("[a](<https://x.org/a)>)|");
  });
});
