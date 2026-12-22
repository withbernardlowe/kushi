import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import type { Position, Selection } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import {
  mountForTest as mount,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  placeCaret,
  unmountAll,
  whileRunning,
} from "./testing.ts";

afterEach(unmountAll);

/** Every position of `text`, in order: each is one stop for the arrow keys. */
const stopsOf = (text: string): Position[] =>
  text
    .split("\n")
    .flatMap((line, index) =>
      Array.from({ length: line.length + 1 }, (_, column) => ({ line: index, column })),
    );

/** Presses `key` `times` times and returns the selection after each. */
const selectionAfterEach = async (
  view: EditorView,
  signal: AbortSignal,
  key: string,
  times: number,
): Promise<Selection[]> => {
  const selections: Selection[] = [];
  for (const _ of whileRunning(signal, times)) {
    await userEvent.keyboard(key);
    await view.settled();
    selections.push(view.state().selection);
  }
  return selections;
};

// Lines that start with hanging text, each between two lines of plain text.
const NOTES = [
  "上\n> 字\n下",
  "上\n>字\n下",
  "上\n  > 字\n下",
  "上\n> > 字\n下",
  "上\n>> 字\n下",
  "上\n> \n下",
  "上\n>\n下",
  "上\n1. 字\n下",
  "上\n  10) 字\n下",
  "上\n1. \n下",
  "上\n> 1. 字\n下",
  "上\n> - 字\n下",
  "上\n> - [ ] 字\n下",
  "上\n> > 1. 字\n下",
  "- 上\n  字\n下",
  "> - 上\n>   字\n下",
  "上\n> 一\n> 二\n1. 三\n2. 四",
  // Inline marks, hidden until the caret touches them, right after the hanging text.
  "上\n> **字**\n下",
  "上\n1. ==字==\n下",
];

// Each test presses at most 20 or so keys each way, one call to the browser
// each (see ONE_CALL_AT_A_TIME_TIMEOUT_MS).
describe.for(NOTES)("the arrow keys in %j", (text) => {
  const stops = stopsOf(text);
  const last = stops.at(-1) ?? { line: 0, column: 0 };

  test.for([
    { name: "", press: (key: string) => `{${key}}`, extend: false },
    { name: "with Shift, ", press: (key: string) => `{Shift>}{${key}}{/Shift}`, extend: true },
  ])(
    "$name← and → stop exactly once at every column",
    { timeout: ONE_CALL_AT_A_TIME_TIMEOUT_MS },
    async ({ press, extend }, { signal }) => {
      const view = mount(text);
      const presses = stops.length - 1;
      /** The selections when a walk from `anchor` stops at each of `focuses`. */
      const walk = (anchor: Position, focuses: readonly Position[]): Selection[] =>
        focuses.map((focus) => ({ anchor: extend ? anchor : focus, focus }));

      await placeCaret(view, last.line, last.column);
      const left = await selectionAfterEach(view, signal, press("ArrowLeft"), presses);
      expect(left).toEqual(walk(last, stops.slice(0, -1).toReversed()));

      await placeCaret(view, 0, 0);
      const right = await selectionAfterEach(view, signal, press("ArrowRight"), presses);
      expect(right).toEqual(walk({ line: 0, column: 0 }, stops.slice(1)));
    },
  );
});
