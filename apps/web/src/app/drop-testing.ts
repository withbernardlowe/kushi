// Files and folders dropped from the computer onto the sidebar, as the
// browser hands them over, for tests of importing (匯入).
import type { DroppedEntry } from "../adapters/dropped-entries.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

/** A file dropped from the computer, as `webkitGetAsEntry()` gives one. */
export const droppedFile = (name: string, content = ""): DroppedEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (success) => success(new File([content], name)),
});

/** A folder dropped from the computer; its reader gives everything, then nothing. */
export const droppedFolder = (name: string, children: readonly DroppedEntry[]): DroppedEntry => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let given = false;
    return {
      readEntries: (success) => {
        const batch = given ? [] : [...children];
        given = true;
        setTimeout(() => success(batch), 0);
      },
    };
  },
});

/**
 * A drag event as the browser sends one for files from Finder: its
 * DataTransfer says `Files`, and each item gives its entry.
 */
export const dragEvent = (
  type: "dragenter" | "dragover" | "dragleave" | "drop",
  entries: readonly DroppedEntry[],
  types: readonly string[] = ["Files"],
) => {
  const event = new DragEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types,
      dropEffect: "none",
      items: entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })),
    },
  });
  return event;
};

/** The file tree's row for the entry named `name`. */
export const rowElement = (name: string): Element =>
  Array.from(document.querySelectorAll("[data-entry-path]")).find(
    (element) => element.getAttribute("title") === name,
  ) ?? panic(`no row named ${name}`);

/** The file tree itself, whose blank part takes a drop for the root. */
export const blankOfTree = (): Element =>
  document.querySelector(".file-tree") ?? panic("no file tree");

/** Drags `entries` over `target` and drops them there. */
export const drop = (target: Element, entries: readonly DroppedEntry[]) => {
  target.dispatchEvent(dragEvent("dragenter", entries));
  target.dispatchEvent(dragEvent("dragover", entries));
  target.dispatchEvent(dragEvent("drop", entries));
};

/** The note list itself, all of which takes a drop for the root. */
export const noteListElement = (): Element =>
  document.querySelector(".note-list") ?? panic("no note list");
