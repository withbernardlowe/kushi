import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "@kushi/core/core/vault/index.ts";
import { createOpenNotes, type OpenNote } from "./open-notes.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/** An editor that counts how often it was focused. */
const editorCounting = () => {
  let focused = 0;
  const note: OpenNote = {
    text: () => "",
    rewriteLinks: () => undefined,
    hold: async () => () => undefined,
    movedTo: () => undefined,
    pending: () => false,
    deleted: () => undefined,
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

describe("editing a note's name", () => {
  /** A note name that counts how often it was put in editing. */
  const counted = () => {
    let edited = 0;
    return { edit: () => (edited += 1), edited: () => edited };
  };

  test("asked for before the note opens, is done once it opens, for that note only, once", () => {
    const notes = createOpenNotes();
    notes.editName(path("未命名.md"));
    const old = counted();
    notes.addNameEditor(path("舊.md"), old.edit);
    expect(old.edited()).toBe(0);
    const untitled = counted();
    const remove = notes.addNameEditor(path("未命名.md"), untitled.edit);
    expect(untitled.edited()).toBe(1);
    remove();
    notes.addNameEditor(path("未命名.md"), untitled.edit);
    expect(untitled.edited()).toBe(1);
  });

  test("asked for while the note is open, is done at once", () => {
    const notes = createOpenNotes();
    const name = counted();
    notes.addNameEditor(path("想法.md"), name.edit);
    notes.editName(path("想法.md"));
    expect(name.edited()).toBe(1);
  });

  test("is not done for a note name removed", () => {
    const notes = createOpenNotes();
    const name = counted();
    notes.addNameEditor(path("想法.md"), name.edit)();
    notes.editName(path("想法.md"));
    expect(name.edited()).toBe(0);
  });
});
