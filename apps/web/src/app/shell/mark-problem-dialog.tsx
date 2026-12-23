import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { MARKER_WORDS_MOST, type MarkerCode } from "@kushi/core/sync/diagnostics/index.ts";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { useModalDialog } from "./dialog.tsx";

type MarkProblemDialogProps = {
  /** Whether the server cannot be reached now, so the marker waits on this device. */
  readonly offline: boolean;
  /** The person marked a problem, with what they wrote; gives the marker's code. */
  readonly onMark: (words: string) => MarkerCode;
  /** Closed, marked or not: 取消, 關閉, Esc, a click outside or the system's back. */
  readonly onClose: () => void;
};

/**
 * 標記問題…: a modal dialog (Dialog in docs/design-system.md) that asks what
 * happened, which may be left empty, and then shows the marker's code
 * (問題標記, GLOSSARY.md) to copy. Closed before 標記, it marks nothing. It
 * opens as it mounts; unmount it once it closes.
 */
export const MarkProblemDialog = (props: MarkProblemDialogProps) => {
  const { dialog } = useModalDialog();
  const ids = useId();
  const [code, setCode] = useState<MarkerCode | undefined>(undefined);
  const close = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      className="dialog mark-problem-dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={props.onClose}
    >
      <h1 id={`${ids}-title`} className="dialog-title">
        {code === undefined ? "標記問題" : "已標記"}
      </h1>
      {code === undefined ? (
        <WhatHappened
          explanation="這句話會原樣送出。筆記內容和檔名不會。"
          action="標記"
          onSubmit={(words) => setCode(props.onMark(words))}
          onCancel={close}
        />
      ) : (
        <Marked code={code} onClose={close}>
          {props.offline
            ? "現在離線，連上之後會自動送出，送到之後 agent 才查得到。"
            : "把編號貼給 agent，就能查前後發生的事。7 天內有效。"}
        </Marked>
      )}
    </dialog>
  );
};

/** The first step: one line of what happened, where it goes, and the button that marks. */
const WhatHappened = (props: {
  /** Where what is written goes. */
  readonly explanation: string;
  readonly action: string;
  readonly onSubmit: (words: string) => void;
  readonly onCancel: () => void;
}) => {
  const ids = useId();
  const box = useRef<HTMLInputElement>(null);
  const [words, setWords] = useState("");
  // React keeps `autoFocus` to itself, so the dialog would focus its first button.
  useEffect(() => box.current?.focus(), []);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(words);
      }}
    >
      <label className="mark-problem-field">
        剛才發生了什麼？（可以不寫）
        <input
          ref={box}
          type="text"
          className="text-field"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={MARKER_WORDS_MOST}
          aria-describedby={`${ids}-explanation`}
          value={words}
          onChange={(event) => setWords(event.currentTarget.value)}
          onKeyDown={(event) => {
            // An input method's Enter picks a candidate; it does not submit the form.
            if (event.key === "Enter" && isCompositionEvent(event.nativeEvent)) {
              event.preventDefault();
            }
          }}
        />
      </label>
      <p id={`${ids}-explanation`} className="dialog-text">
        {props.explanation}
      </p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={props.onCancel}>
          取消
        </button>
        <button type="submit" className="button button-primary">
          {props.action}
        </button>
      </div>
    </form>
  );
};

/** The second step: the code, to copy, and what to do with it. */
const Marked = (props: {
  readonly code: MarkerCode;
  readonly children: ReactNode;
  readonly onClose: () => void;
}) => {
  const shown = useRef<HTMLOutputElement>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  // The button that marked is gone, and the focus with it.
  useEffect(() => copy.current?.focus(), []);

  const copyCode = () =>
    void fromPromise(
      () => navigator.clipboard.writeText(props.code),
      () => undefined,
    ).then((result) =>
      match(result, {
        Ok: () => setCopied(true),
        // Selected, it can be copied by hand.
        Err: () => {
          if (shown.current !== null) getSelection()?.selectAllChildren(shown.current);
        },
      }),
    );

  return (
    <>
      <div className="mark-problem-code">
        <output ref={shown} aria-label="編號">
          {props.code}
        </output>
        <button ref={copy} type="button" className="button" onClick={copyCode}>
          {copied ? "已複製" : "複製"}
        </button>
      </div>
      <p className="dialog-text">{props.children}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={props.onClose}>
          關閉
        </button>
      </div>
    </>
  );
};
