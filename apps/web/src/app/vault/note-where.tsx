import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { spacedPath } from "./spaced-path.ts";

/** What a folder path cut from the front starts with. */
const CUT = "… / ";

/** Room left over, so that a width rounded down does not end the path in a … of its own. */
const SLACK_PX = 0.5;

/** Reads how much of a line's folder fits; returns what shows that much. */
type Measure = () => () => void;

/** The lines followed, by each element whose size says how much of the folder fits. */
const measures = new Map<Element, Measure>();
let observer: ResizeObserver | undefined;

/**
 * One observer for all the lines: what changes the width of the list changes
 * them all. Each is read before any is changed, so the page is laid out once
 * more and not once for each, and before the next frame is painted.
 */
const observing = (): ResizeObserver =>
  (observer ??= new ResizeObserver((entries) => {
    const changed = new Set(entries.flatMap(({ target }) => measures.get(target) ?? []));
    const shows = Array.from(changed, (measure) => measure());
    flushSync(() => {
      for (const show of shows) show();
    });
  }));

/** Has `measure` called once `elements` are laid out, and as their sizes change; returns a function that stops. */
const follow = (elements: readonly Element[], measure: Measure): (() => void) => {
  for (const element of elements) {
    measures.set(element, measure);
    observing().observe(element);
  }
  return () => {
    for (const element of elements) {
      observing().unobserve(element);
      measures.delete(element);
    }
  };
};

/** Where each folder of `path` starts in it once it is spaced. */
const startsOf = (path: string): readonly number[] => {
  const starts = [0];
  for (const folder of path.split("/").slice(0, -1)) {
    starts.push((starts.at(-1) ?? 0) + spacedPath(`${folder}/`).length);
  }
  return starts;
};

/**
 * The folder on a note's line, `path` being as seen from the filter folder.
 * Too long for the line, it loses whole folders from the front, as few as
 * will do; the one nearest the note is only ever cut at its end. All of it
 * is there for a screen reader, unseen, and that is what is measured: what
 * is shown has no say in it.
 */
const Folder = ({ path }: { readonly path: string }) => {
  const spaced = spacedPath(path);
  const starts = startsOf(path);
  /** How many of the first folders are left out. */
  const [leftOut, setLeftOut] = useState(0);
  const saidRef = useRef<HTMLSpanElement>(null);
  const cutRef = useRef<HTMLSpanElement>(null);
  const several = starts.length > 1;
  useLayoutEffect(() => {
    const said = saidRef.current;
    const cut = cutRef.current;
    const line = said?.parentElement;
    const text = said?.firstChild;
    if (!said || !cut || !line || !text) return undefined;
    /** The dot and the time, when there is one. */
    const after = Array.from(line.querySelectorAll(":scope > .note-list-folder ~ *"));
    return follow([line, said, cut, ...after], () => {
      const room =
        line.getBoundingClientRect().width -
        after.reduce((sum, each) => sum + each.getBoundingClientRect().width, 0) -
        SLACK_PX;
      const { right } = said.getBoundingClientRect();
      const cutWidth = cut.getBoundingClientRect().width;
      const range = document.createRange();
      const from = startsOf(path).map((start) => {
        range.setStart(text, start);
        range.setEndAfter(text);
        return range.getBoundingClientRect().left;
      });
      const fits = from.findIndex(
        (start, index) => right - start + (index === 0 ? 0 : cutWidth) <= room,
      );
      const next = fits === -1 ? from.length - 1 : fits;
      return () => setLeftOut(next);
    });
  }, [path]);
  return (
    <>
      <span ref={saidRef} className="note-list-folder-said">
        {spaced}
      </span>
      {several && (
        <span ref={cutRef} className="note-list-folder-cut" aria-hidden="true">
          {CUT}
        </span>
      )}
      <span className="note-list-folder" aria-hidden="true">
        {leftOut === 0 ? spaced : `${CUT}${spaced.slice(starts[leftOut])}`}
      </span>
    </>
  );
};

/** 「目錄 · 時間」, the third line of a note's row; the folder is undefined right in the filter folder. */
export const NoteWhere = (props: {
  readonly folder: string | undefined;
  readonly time: string | undefined;
}) => {
  const { folder, time } = props;
  return (
    <span className="note-list-where">
      {/* Made again for another folder, or with a time where there was none: that is another line to follow. */}
      {folder !== undefined && <Folder key={`${folder}/${time !== undefined}`} path={folder} />}
      {folder !== undefined && time !== undefined && (
        <span className="note-list-dot" aria-hidden="true">
          {" · "}
        </span>
      )}
      {time !== undefined && <span className="note-list-time">{time}</span>}
    </span>
  );
};
