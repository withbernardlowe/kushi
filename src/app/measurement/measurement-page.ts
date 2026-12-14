// The measurement page: only the editor, with the app's styles, for
// `pnpm perf:compare` (scripts/perf/compare.ts). That command builds this
// page from the anchor commit and from the working tree, and drives both
// with the same code through `window.kushiMeasurement`.
//
// Keep that interface small and never change its shape: an anchor built
// before the change could not be driven any more. If it must change, the
// same PR moves the anchor (docs/agents/testing.md). Not part of the app:
// vite.measurement.config.ts builds it on its own.
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/base.css";
import { vaultFilesOf } from "../../core/links/index.ts";
import { childPath, type VaultEntry } from "../../core/vault/index.ts";
import { caret } from "../../editor/core/index.ts";
import { type EditorView, mountEditor } from "../../editor/view/index.ts";
import { panic } from "../../lib/result/index.ts";

export type MeasurementPage = {
  /**
   * Replaces the editor with a focused one for `text`, with `files` (vault
   * paths such as `日記/今天.md`) listed for the link suggestions. Returns
   * the editable element.
   */
  readonly mount: (text: string, files: readonly string[]) => HTMLElement;
  /** Puts the caret at `line`, `column` (0-based) of the mounted editor. */
  readonly placeCaret: (line: number, column: number) => void;
};

declare global {
  interface Window {
    kushiMeasurement: MeasurementPage;
  }
}

let view: EditorView | undefined;

window.kushiMeasurement = {
  mount: (text, files) => {
    view?.destroy();
    document.body.replaceChildren();
    const host = document.createElement("main");
    host.style.maxWidth = "42rem";
    host.style.margin = "0 auto";
    document.body.append(host);
    const vault = vaultFilesOf(
      files.map((path): VaultEntry => ({
        kind: "file",
        name: path.slice(path.lastIndexOf("/") + 1),
        path: childPath(undefined, path),
      })),
    );
    view = mountEditor(host, text, {
      linkFiles: { current: () => vault, onChange: () => () => {} },
    });
    view.focus();
    return view.element;
  },
  placeCaret: (line, column) => {
    (view ?? panic("mount an editor first")).select(caret(line, column));
  },
};
