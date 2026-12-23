// What the app does with the vault's files, told to the Diagnostic Log
// (診斷紀錄). It looks on: a promise it is given is handed back as it is, and
// nothing waits for what is recorded.
import { useRouteContext } from "@tanstack/react-router";
import type { saveNote } from "@kushi/core/core/saving/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  type DiagnosticId,
  type Failure,
  failureOf,
  fileAt,
  type Recorder,
} from "@kushi/core/sync/diagnostics/index.ts";
import { vaultIn } from "../../adapters/remote-vault.ts";

/** The recorder of the app: what is started with it is about the vault open then. */
export const useRecorder = (): Recorder =>
  useRouteContext({ from: "__root__" }).diagnostics.recorder;

/** The size of `text` in bytes, for an event of `operation`; not counted when nothing is recorded. */
export const sizeFor = (operation: { readonly id: DiagnosticId | undefined }, text: string) =>
  operation.id === undefined ? undefined : encodeUtf8(text).byteLength;

/**
 * `save` (`saveNote` or `restoreNote`), each of its saves recorded: how it
 * ended, and the conflict copy it made. The requests it makes are told as
 * part of it. A save that had nothing to write is not.
 */
export const recordingSave =
  (recorder: Recorder, save: typeof saveNote, putBack = false): typeof saveNote =>
  (vault, saved, text, at) => {
    const operation = recorder.start("NoteSaved");
    const saving = save(vaultIn(vault, operation.id), saved, text, at);
    const end = (
      outcome: "saved" | "kept-both" | "failed",
      files: number,
      why: Partial<Failure> = {},
    ) =>
      operation.end({
        outcome,
        files,
        putBack,
        path: fileAt(saved.path, sizeFor(operation, text)),
        ...why,
      });
    void saving.then(
      (result) => {
        if (result._tag === "Err") {
          end("failed", 0, failureOf(result.error));
        } else if (result.value._tag === "KeptBoth") {
          recorder.record({
            _tag: "ConflictCopyMade",
            operation: operation.id,
            path: fileAt(saved.path),
            copy: fileAt(result.value.copy.path),
          });
          end("kept-both", 1);
        } else if (result.value.saved !== saved) {
          end("saved", 1);
        }
      },
      // A defect: it is recorded as the exception it is, by whoever it reaches.
      () => end("failed", 0),
    );
    return saving;
  };
