import { useEffect, useSyncExternalStore } from "react";
import type { Notice, Notices } from "./notices.ts";

/** Icons in docs/design-system.md: 16px, 1.5 stroke, round caps, the text's colour. */
const NoticeIcon = ({ tone }: { readonly tone: Notice["tone"] }) => (
  <svg
    className="notice-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
  >
    <circle cx="8" cy="8" r="6.25" />
    {tone === "info" ? <path d="M8 7.25v3.5M8 5.1v.05" /> : <path d="M8 4.75v3.75M8 10.9v.05" />}
  </svg>
);

/**
 * Where notices show (Notice in docs/design-system.md): the bottom right,
 * outside the text column. The status region is always in the page, so a
 * screen reader announces each notice as it comes, and nothing in it takes
 * focus. While `immersed`, only `warn` and `danger` notices show; an `info` notice
 * that came meanwhile shows once immersion ends.
 */
export const NoticeArea = (props: { readonly notices: Notices; readonly immersed: boolean }) => {
  const { notices, immersed } = props;
  const list = useSyncExternalStore(notices.subscribe, notices.list);
  useEffect(() => notices.hold(immersed), [notices, immersed]);
  const shown = immersed ? list.filter((notice) => notice.tone !== "info") : list;
  return (
    <div role="status" aria-label="通知" className="notice-area">
      {shown.map((notice) => (
        <div
          key={notice.key}
          className="notice"
          data-tone={notice.tone}
          onMouseEnter={() => notices.use(notice.key, true)}
          onMouseLeave={({ currentTarget }) =>
            notices.use(notice.key, currentTarget.contains(document.activeElement))
          }
          onFocus={() => notices.use(notice.key, true)}
          onBlur={({ currentTarget }) => notices.use(notice.key, currentTarget.matches(":hover"))}
        >
          <NoticeIcon tone={notice.tone} />
          <p className="notice-text">
            {notice.note !== undefined && (
              <>
                「
                <button type="button" className="notice-note" onClick={notice.note.run}>
                  {notice.note.label}
                </button>
                」
              </>
            )}
            {notice.text}
          </p>
          {notice.notes !== undefined && notice.notes.length > 0 && (
            <ul className="notice-notes">
              {notice.notes.map((note) => (
                <li key={note.label}>
                  <button type="button" className="notice-note" onClick={note.run}>
                    {note.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {notice.lines !== undefined && notice.lines.length > 0 && (
            <ul className="notice-lines">
              {notice.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {notice.actions !== undefined && notice.actions.length > 0 && (
            <div className="notice-actions">
              {notice.actions.map((action) => (
                <button key={action.label} type="button" className="button" onClick={action.run}>
                  {action.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
