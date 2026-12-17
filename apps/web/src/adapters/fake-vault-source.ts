import { ok } from "@kushi/core/lib/result/index.ts";
import type { OpenOutcome, ResumeOutcome, VaultSource, VaultStart } from "./vault-source.ts";

/**
 * A vault source that answers as told, for app tests and for `pnpm dev`
 * with `?fake-vault=` (see docs/agents/testing.md): it starts in `start`,
 * the folder picker gives `pick()`, cancelled when there is none, and asking
 * for permission again gives `resume()`, denied when there is none.
 */
export const fakeVaultSource = (options: {
  readonly start: VaultStart;
  readonly pick?: () => OpenOutcome;
  readonly resume?: () => ResumeOutcome;
}): VaultSource => ({
  start: async () => options.start,
  open: async () => ok(options.pick?.() ?? { _tag: "Cancelled" }),
  resume: async () => options.resume?.() ?? { _tag: "Denied" },
});
