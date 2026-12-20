import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import type {
  ActivityEntry,
  ActivityPage,
  ActivityQuery,
  RequestError,
} from "@kushi/core/sync/protocol.ts";
import { daysOf, type SentencePart } from "./activity-view.ts";
import "../styles/activity.css";

/** What the screen has of the log: reading it, the entries read so far, or why it could not. */
type Loaded =
  | { readonly _tag: "Loading" }
  | {
      readonly _tag: "Loaded";
      readonly entries: readonly ActivityEntry[];
      readonly next?: string;
      readonly more: "idle" | "loading" | "failed";
    }
  | { readonly _tag: "Failed"; readonly offline: boolean };

const failedOf = (error: RequestError): Loaded => ({
  _tag: "Failed",
  offline: error._tag === "ServerUnreachable",
});

/**
 * The activity log (活動紀錄) of a vault on a Kushi server, in the main
 * area (ActivityLog in docs/design-system.md): a heading, then the entries
 * grouped by day, newest first, each a time, a sentence whose paths open
 * their files, details, and the device or integration key that made it.
 */
export const ActivityLog = (props: {
  readonly vaultName: string;
  /** Reads a page of the log from the server. */
  readonly read: (query?: ActivityQuery) => AsyncResult<ActivityPage, RequestError>;
  /** The time now, which tells 今天 and 昨天 and whether a deleted file is still in the trash. */
  readonly now: () => Date;
}) => {
  // Counts up each time 再試一次 reads the log again: the entries start anew.
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="activity-log">
      <header className="activity-header">
        <h1>活動紀錄</h1>
        <p>「{props.vaultName}」最近 90 天發生的事，每台裝置看到的都一樣。</p>
      </header>
      <Entries
        key={attempt}
        read={props.read}
        now={props.now}
        onRetry={() => setAttempt((count) => count + 1)}
      />
    </div>
  );
};

/** The log's entries, read when shown, and a page more each time asked. */
const Entries = (props: {
  readonly read: (query?: ActivityQuery) => AsyncResult<ActivityPage, RequestError>;
  readonly now: () => Date;
  /** Reads the log again from its first page. */
  readonly onRetry: () => void;
}) => {
  const { read } = props;
  const [loaded, setLoaded] = useState<Loaded>({ _tag: "Loading" });

  useEffect(() => {
    let current = true;
    void read().then((page) => {
      if (!current) return;
      setLoaded(
        page._tag === "Ok" ? { _tag: "Loaded", ...page.value, more: "idle" } : failedOf(page.error),
      );
    });
    return () => {
      current = false;
    };
  }, [read]);

  const readMore = async (before: string) => {
    setLoaded((shown) => (shown._tag === "Loaded" ? { ...shown, more: "loading" } : shown));
    const page = await read({ before });
    setLoaded((shown) => {
      if (shown._tag !== "Loaded") return shown;
      if (page._tag === "Err") return { ...shown, more: "failed" };
      const { next } = page.value;
      return {
        _tag: "Loaded",
        entries: [...shown.entries, ...page.value.entries],
        ...(next === undefined ? {} : { next }),
        more: "idle",
      };
    });
  };

  return (
    <>
      {loaded._tag === "Loading" && <p className="activity-note">正在讀取活動紀錄…</p>}
      {loaded._tag === "Failed" && (
        <div className="activity-failed" role="alert">
          <p className="activity-note">
            {loaded.offline ? "離線時看不到活動紀錄。" : "沒辦法讀取活動紀錄。"}
          </p>
          <button type="button" className="button" onClick={props.onRetry}>
            再試一次
          </button>
        </div>
      )}
      {loaded._tag === "Loaded" && loaded.entries.length === 0 && (
        <p className="activity-note">還沒有任何紀錄。</p>
      )}
      {loaded._tag === "Loaded" &&
        daysOf(loaded.entries, props.now()).map((day) => (
          <section key={day.label} className="activity-day" aria-label={day.label}>
            <h2>{day.label}</h2>
            <ol>
              {day.entries.map((entry) => (
                <li key={entry.id} className="activity-entry">
                  <span className="activity-time">{entry.time}</span>
                  <span className="activity-dot" aria-hidden="true" />
                  <div className="activity-line">
                    <p className="activity-what">
                      {entry.sentence.map((part, index) => (
                        <SentencePiece key={index} part={part} />
                      ))}
                    </p>
                    {entry.detail !== undefined && (
                      <p className="activity-detail">{entry.detail}</p>
                    )}
                    {entry.list !== undefined && (
                      <ul className="activity-list" aria-label={entry.list.label}>
                        {entry.list.paths.map((path) => (
                          <li key={path}>
                            <SentencePiece part={{ _tag: "File", path }} />
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="activity-actor">{entry.actor}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ))}
      {loaded._tag === "Loaded" && loaded.next !== undefined && (
        <div className="activity-more">
          {loaded.more === "failed" && <p className="activity-note">沒辦法讀取更早的紀錄。</p>}
          <button
            type="button"
            className="button"
            disabled={loaded.more === "loading"}
            onClick={() => {
              if (loaded.next !== undefined) void readMore(loaded.next);
            }}
          >
            顯示更早的紀錄
          </button>
        </div>
      )}
    </>
  );
};

/** A piece of a sentence: its text, or a path as a link that opens its file. */
const SentencePiece = (props: { readonly part: SentencePart }) =>
  props.part._tag === "Text" ? (
    props.part.text
  ) : (
    <Link to="/n/$" params={{ _splat: props.part.path }} className="activity-path">
      {props.part.path}
    </Link>
  );
