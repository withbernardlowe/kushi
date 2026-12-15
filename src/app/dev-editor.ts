import type { EditorView } from "../editor/view/index.ts";
import {
  checkConsistency,
  type EditorSnapshot,
  logMismatches,
  type Mismatch,
  snapshotOf,
} from "../editor/view/snapshot.ts";

// Dev builds only: the app loads this module with a dynamic import under
// `import.meta.env.DEV`, so a production build neither loads nor bundles
// it, nor the snapshot module it imports (scripts/verify-dist.ts checks).

/**
 * The editor's `checkAfterInput` in dev builds: logs how the lines an input
 * drew disagree with the model (`logMismatches`).
 */
export const checkAfterInput = logMismatches;

/**
 * The open note's editor as `globalThis.kushiDevEditor` gives it to agents
 * under `pnpm dev` (docs/agents/testing.md): the editor itself, plus what it
 * shows and how that disagrees with its model, to call from Playwright's
 * `page.evaluate`.
 */
export type DevEditor = EditorView & {
  /** What the editor shows, read from its DOM (`snapshotOf`). */
  readonly snapshot: () => EditorSnapshot;
  /** How the whole screen disagrees with the model: none when they agree (`checkConsistency`). */
  readonly check: () => Mismatch[];
};

declare global {
  var kushiDevEditor: DevEditor | undefined;
}

/**
 * Makes `view` `globalThis.kushiDevEditor`; returns a function that removes
 * it, unless another editor took its place meanwhile.
 */
export const showToAgents = (view: EditorView): (() => void) => {
  const shown: DevEditor = {
    ...view,
    snapshot: () => snapshotOf(view),
    check: () => checkConsistency(view),
  };
  globalThis.kushiDevEditor = shown;
  return () => {
    if (globalThis.kushiDevEditor === shown) Reflect.deleteProperty(globalThis, "kushiDevEditor");
  };
};
