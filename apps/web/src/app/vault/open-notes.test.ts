import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "@kushi/core/core/vault/index.ts";
import { createOpenNotes, type OpenNote } from "./open-notes.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/** An editor that counts how often it was focused. */
const editorCounting = () => {
  let focused = 0;
  const note: OpenNote = {
    text: () => "",
    replace: () => undefined,
    hold: async () => () => undefined,
    movedTo: () => undefined,
    focusAtStart: () => {
      focused += 1;
    },
  };
  return { note, focused: () => focused };
};

describe("focusing a note once it opens", () => {
  test("focuses the editor on that note when it is added, not one on another note", () => {
    const notes = createOpenNotes();
    const other = editorCounting();
    const created = editorCounting();
    notes.focusOnceOpen(path("新.md"));
    notes.add(path("舊.md"), other.note);
    expect(other.focused()).toBe(0);
    notes.add(path("新.md"), created.note);
    expect(created.focused()).toBe(1);
  });

  test("focuses it again when it is added again, as React's strict mode does", () => {
    const notes = createOpenNotes();
    const first = editorCounting();
    const second = editorCounting();
    notes.focusOnceOpen(path("新.md"));
    notes.add(path("新.md"), first.note)();
    notes.add(path("新.md"), second.note);
    expect(second.focused()).toBe(1);
  });

  test("forgets it once an editor on another note is added after it", () => {
    const notes = createOpenNotes();
    const later = editorCounting();
    notes.focusOnceOpen(path("新.md"));
    notes.add(path("新.md"), editorCounting().note);
    notes.add(path("別的.md"), editorCounting().note);
    notes.add(path("新.md"), later.note);
    expect(later.focused()).toBe(0);
  });
});

describe("editing a note's name once it opens", () => {
  test("is asked for once, for that note only", () => {
    const notes = createOpenNotes();
    notes.editNameOnceOpen(path("未命名.md"));
    expect(notes.takeNameToEdit(path("舊.md"))).toBe(false);
    expect(notes.takeNameToEdit(path("未命名.md"))).toBe(true);
    expect(notes.takeNameToEdit(path("未命名.md"))).toBe(false);
  });
});
