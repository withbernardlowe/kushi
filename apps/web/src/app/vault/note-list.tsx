import { Link, useParams } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ListedNote,
  type NoteGroup,
  noteList,
  type NoteListFile,
} from "@kushi/core/core/note-list/index.ts";
import {
  folderOf,
  nameOf,
  type NotePath,
  notePathOf,
  pathInside,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { DropLabel, useDropTarget } from "./drop-import.tsx";
import { FilterChips } from "./filter-chips.tsx";
import type { LeftListPlace } from "./list-place.ts";
import { useNotePreview, useNotePreviews, useNoteThumbnail } from "./note-previews.ts";
import { useSaving } from "./saving-context.ts";
import { spacedPath } from "./spaced-path.ts";
import { useVaultListing } from "./vault-listing.ts";

/** How many notes are listed at first, and how many more each time the list is scrolled to its end. */
const BATCH = 60;

const MINUTE_MS = 60_000;

/** What the list is made from until the vault is first listed. */
const NO_FILES: readonly NoteListFile[] = [];
const NO_FOLDERS: readonly NotePath[] = [];

/**
 * The time now, for `files`: read again whenever they change, and as each
 * minute of the clock starts, so the times shown and, at midnight, the
 * groups keep up.
 */
const useNow = (clock: Clock, files: unknown): Date => {
  const [read, setRead] = useState(() => ({ files, now: clock.now() }));
  if (read.files !== files) setRead({ files, now: clock.now() });
  useEffect(() => {
    let cancel: () => void;
    const waitForNextMinute = () => {
      cancel = clock.after(MINUTE_MS - (clock.now().getTime() % MINUTE_MS), () => {
        setRead((last) => ({ ...last, now: clock.now() }));
        waitForNextMinute();
      });
    };
    waitForNextMinute();
    return () => cancel();
  }, [clock]);
  return read.now;
};

/** The first `count` notes of `groups`, in their groups. */
const firstNotes = (groups: readonly NoteGroup[], count: number): readonly NoteGroup[] => {
  let left = count;
  return groups.flatMap((group) => {
    const notes = group.notes.slice(0, left);
    left -= notes.length;
    return notes.length === 0 ? [] : [{ ...group, notes }];
  });
};

/** Where the note at `path` is, as seen from the filter folder it is under. */
const placeIn = (path: NotePath, filterFolder: NotePath | undefined): string =>
  withoutNoteExtension(filterFolder === undefined ? path : pathInside(path, filterFolder));

/** The folder the note at `path` is in, as seen from the filter folder; undefined right in it. */
const folderFrom = (path: NotePath, filterFolder: NotePath | undefined): string | undefined => {
  const folder = folderOf(path);
  if (folder === undefined || folder === filterFolder) return undefined;
  const inside = filterFolder === undefined ? folder : pathInside(folder, filterFolder);
  return spacedPath(inside);
};

/** Follows whether the row `row` of the note at `path` is near the view; returns a function that stops. */
type FollowRow = (row: Element, path: NotePath) => () => void;

/**
 * Has the previews of the rows in view in `scroller`, or up to its height
 * away from it, read: a row's is there by the time it is scrolled to.
 */
const useNearRows = (scroller: RefObject<Element | null>): FollowRow => {
  const previews = useNotePreviews();
  const followed = useRef<{ observer: IntersectionObserver; paths: Map<Element, NotePath> }>(
    undefined,
  );
  return useCallback(
    (row, path) => {
      const making = () => {
        const paths = new Map<Element, NotePath>();
        const observer = new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting } of entries) {
              const at = paths.get(target);
              if (at !== undefined) previews.setNear(at, isIntersecting);
            }
          },
          { root: scroller.current, rootMargin: "100% 0px" },
        );
        return { observer, paths };
      };
      const { observer, paths } = (followed.current ??= making());
      paths.set(row, path);
      observer.observe(row);
      return () => {
        observer.unobserve(row);
        paths.delete(row);
        previews.setNear(path, false);
      };
    },
    [previews, scroller],
  );
};

/** The second line of a row: the note's first line, blank until it is read. */
const PreviewLine = (props: { readonly path: NotePath }) => {
  const preview = useNotePreview(props.path);
  const missing =
    preview?._tag === "NotDownloaded"
      ? "還沒下載"
      : preview !== undefined && preview.firstLine === undefined
        ? "沒有內文"
        : undefined;
  return (
    <span className="note-list-preview" data-missing={missing === undefined ? undefined : ""}>
      {missing ?? (preview?._tag === "Read" ? preview.firstLine : undefined)}
    </span>
  );
};

/**
 * The thumbnail (縮圖) at the end of a row; nothing until there is one, and
 * for a note without. Decoration, which a screen reader does not say.
 */
const Thumbnail = (props: { readonly path: NotePath }) => {
  const url = useNoteThumbnail(props.path);
  if (url === undefined) return null;
  // Dragged on its own, an image is a file, which the list would offer to import.
  return <img className="note-list-thumbnail" src={url} alt="" draggable={false} />;
};

/**
 * A note's row. Drawn again only when what it is given changes: a batch
 * added, or the focus moved, leaves the thousands already listed alone.
 */
const NoteRow = memo(function NoteRow(props: {
  readonly path: NotePath;
  readonly time: ListedNote["time"];
  readonly filterFolder: NotePath | undefined;
  readonly current: boolean;
  readonly tabStop: boolean;
  readonly follow: FollowRow;
}) {
  const { path, time, follow } = props;
  const row = useRef<HTMLAnchorElement>(null);
  useEffect(() => (row.current === null ? undefined : follow(row.current, path)), [follow, path]);
  const folder = folderFrom(path, props.filterFolder);
  return (
    <Link
      ref={row}
      to="/n/$"
      params={{ _splat: path }}
      className="note-list-row"
      data-note-path={path}
      title={placeIn(path, props.filterFolder)}
      tabIndex={props.tabStop ? 0 : -1}
      aria-current={props.current ? "page" : undefined}
    >
      <span className="note-list-name">{withoutNoteExtension(nameOf(path))}</span>
      <PreviewLine path={path} />
      <Thumbnail path={path} />
      <span className="note-list-where">
        {folder !== undefined && <span className="note-list-folder">{folder}</span>}
        {folder !== undefined && time !== undefined && <span aria-hidden="true"> · </span>}
        {time !== undefined && <span className="note-list-time">{time}</span>}
      </span>
    </Link>
  );
});

/** At the end of the rows listed: calls `onReached` as it scrolls into view. */
const ListEnd = (props: { readonly onReached: () => void }) => {
  const end = useRef<HTMLDivElement>(null);
  const { onReached } = props;
  useEffect(() => {
    if (end.current === null) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onReached();
    });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [onReached]);
  return <div ref={end} className="note-list-end" />;
};

/**
 * The notes of the note list, in their groups. A click or Enter opens a
 * note. They are one Tab stop, moved in with ↑ ↓ Home End. Only a first
 * batch of rows is drawn; the next is added as the list is scrolled to its
 * end. Files dragged in from the computer are imported into the root.
 */
const Notes = (props: {
  readonly groups: readonly NoteGroup[];
  readonly filterFolder: NotePath | undefined;
  /** What to say in place of the notes, when there are none to show. */
  readonly status: string | undefined;
  /** What the notes scroll in. */
  readonly scroller: RefObject<Element | null>;
  readonly leftPlace: LeftListPlace | undefined;
}) => {
  const { groups, filterFolder, scroller, leftPlace } = props;
  const follow = useNearRows(scroller);
  const { _splat: raw } = useParams({ strict: false });
  const current = notePathOf(raw ?? "");
  const paths = groups.flatMap((group) => group.notes.map((note) => note.path));
  const [count, setCount] = useState(() => leftPlace?.leftIn(filterFolder)?.count ?? BATCH);
  /** The row last focused: the Tab stop while it is listed. */
  const [active, setActive] = useState<NotePath | undefined>(undefined);
  const listed = paths.slice(0, count);
  const tabStop = [active, current].find((path) => path !== undefined && listed.includes(path));
  const idPrefix = useId();
  const navRef = useRef<HTMLElement>(null);
  /** The row that has the focus, or is to have it once it is listed. */
  const focused = useRef<NotePath | undefined>(undefined);

  // It lists no folders: files dropped anywhere on it go to the root.
  const { dropAt, handlers } = useDropTarget();

  const focusRow = (path: NotePath | undefined) => {
    const row = Array.from(
      navRef.current?.querySelectorAll<HTMLElement>("[data-note-path]") ?? [],
    ).find((element) => element.dataset["notePath"] === path);
    row?.focus();
  };

  const putBack = useEffectEvent((element: Element) => {
    const left = leftPlace?.leftIn(filterFolder);
    if (left !== undefined) element.scrollTop = left.scrollTop;
  });
  const leave = useEffectEvent((element: Element) => {
    leftPlace?.leave(filterFolder, { count, scrollTop: element.scrollTop });
  });
  useLayoutEffect(() => {
    // Not `scroller`, whose ref is set only after the effects of what is in it.
    const element = navRef.current?.parentElement;
    if (element === null || element === undefined) return undefined;
    putBack(element);
    return () => leave(element);
  }, []);

  // A row that moves to another group is drawn anew, and one of the next
  // batch is not drawn yet: the focus goes to it once it is.
  useLayoutEffect(() => {
    if (focused.current === undefined) return;
    const { activeElement } = document;
    const elsewhere = activeElement !== null && activeElement !== document.body;
    if (elsewhere && navRef.current?.contains(activeElement) !== true) return;
    if (activeElement instanceof HTMLElement) {
      if (activeElement.dataset["notePath"] === focused.current) return;
    }
    focusRow(focused.current);
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const { target } = event;
    if (!(target instanceof HTMLElement)) return;
    const index = listed.findIndex((path) => path === target.dataset["notePath"]);
    if (index === -1) return;
    const to: Record<string, number | undefined> = {
      ArrowDown: Math.min(index + 1, paths.length - 1),
      ArrowUp: Math.max(index - 1, 0),
      Home: 0,
      End: listed.length - 1,
    };
    const next = to[event.key];
    if (next === undefined || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    event.preventDefault();
    if (next < listed.length) {
      focusRow(paths[next]);
      return;
    }
    focused.current = paths[next];
    setCount((shown) => shown + BATCH);
  };

  return (
    <nav
      ref={navRef}
      className="note-list"
      aria-label="筆記清單"
      data-drop-target={dropAt === undefined ? undefined : ""}
      {...handlers}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const path = paths.find((each) => each === event.target.dataset["notePath"]);
        focused.current = path;
        setActive(path);
      }}
      onBlur={(event) => {
        // The window losing the focus leaves it on the row.
        if (document.activeElement !== event.target) focused.current = undefined;
      }}
    >
      {dropAt !== undefined && <DropLabel at={dropAt} />}
      {props.status !== undefined && <p className="note-list-status">{props.status}</p>}
      {firstNotes(groups, count).map((group, index) => (
        <section key={group.title} aria-labelledby={`${idPrefix}-${index}`}>
          <h2 id={`${idPrefix}-${index}`} className="note-list-heading">
            {group.title}
          </h2>
          <ul className="note-list-rows">
            {group.notes.map((note) => (
              <li key={note.path}>
                <NoteRow
                  path={note.path}
                  time={note.time}
                  filterFolder={props.filterFolder}
                  current={note.path === current}
                  tabStop={note.path === (tabStop ?? listed[0])}
                  follow={follow}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {/* Made again for each batch: when that one does not fill the sidebar either, the next follows. */}
      {count < paths.length && (
        <ListEnd key={count} onReached={() => setCount((shown) => shown + BATCH)} />
      )}
    </nav>
  );
};

/**
 * The note list (筆記清單) in the sidebar: the notes under the filter folder,
 * last modified first, in groups by when that was. The filter chips that
 * choose the folder and the count of notes stay above it as it scrolls.
 */
export const NoteList = (props: {
  /** The filter folder (篩選目錄); undefined for the whole vault. */
  readonly filterFolder: NotePath | undefined;
  readonly onFilter: (folder: NotePath | undefined) => void;
  /** Keeps where the list is as it is taken away, and has it start there when made again. */
  readonly leftPlace?: LeftListPlace | undefined;
}) => {
  const { filterFolder } = props;
  const listing = useVaultListing();
  const { clock } = useSaving();
  const files = useSyncExternalStore(listing.subscribeNoteListFiles, listing.noteListFiles);
  const folders = useSyncExternalStore(listing.subscribeNoteListFiles, listing.folders);
  const failed = useSyncExternalStore(listing.subscribeNoteListFiles, listing.failed);
  const now = useNow(clock, files);
  const scroller = useRef<HTMLDivElement>(null);
  const { groups, count, path, subfolders } = useMemo(
    () => noteList({ files: files ?? NO_FILES, folders: folders ?? NO_FOLDERS, filterFolder, now }),
    [files, folders, filterFolder, now],
  );
  const statusOf = (): string | undefined => {
    if (files === undefined) return failed ? "沒辦法列出筆記。" : "正在列出筆記…";
    if (count > 0) return undefined;
    return filterFolder === undefined ? "還沒有筆記。" : "這裡沒有筆記。";
  };
  return (
    <>
      <div className="note-list-head">
        <FilterChips path={path} subfolders={subfolders} onFilter={props.onFilter} />
        {files !== undefined && (
          <p className="note-list-count">
            <span>{filterFolder === undefined ? "整個筆記庫" : "含子目錄"}</span>
            <span>{count} 篇</span>
          </p>
        )}
      </div>
      {/* Made again for each filter folder, so that it starts at the top with its first batch. */}
      <div key={filterFolder ?? ""} ref={scroller} className="sidebar-body">
        <Notes
          groups={groups}
          filterFolder={filterFolder}
          status={statusOf()}
          scroller={scroller}
          leftPlace={props.leftPlace}
        />
      </div>
    </>
  );
};
