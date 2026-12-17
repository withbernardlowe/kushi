import type { AsyncResult } from "../../lib/result/index.ts";
import type { Vault } from "../vault/vault.ts";
import type { ImportPlan, PlannedFile } from "./import-plan.ts";

/**
 * Where an import writes: the vault's own create methods, which never write
 * over anything. A local folder and a Kushi server both give these.
 */
export type ImportWriter = Pick<Vault, "createFolder" | "createFile">;

export type ImportOutcome = {
  /** The files now in the vault. */
  readonly written: readonly PlannedFile[];
  /** The files that could not be read or written (something appeared at the path meanwhile). */
  readonly failed: readonly PlannedFile[];
};

/**
 * Carries out `plan`: makes its folders in order, then writes its files,
 * `concurrency` at a time (1 for a local folder; more for a server, where
 * each file is a request). A file that fails does not stop the rest. Calls
 * `onProgress` with the number of files done after each one.
 */
export const runImport = async <E>(
  plan: ImportPlan,
  options: {
    readonly read: (from: string) => AsyncResult<Uint8Array<ArrayBuffer>, E>;
    readonly writer: ImportWriter;
    readonly concurrency?: number;
    readonly onProgress?: (done: number, total: number) => void;
  },
): Promise<ImportOutcome> => {
  // A folder already there (made meanwhile) is as good as made.
  for (const folder of plan.folders) await options.writer.createFolder(folder);
  const written: PlannedFile[] = [];
  const failed: PlannedFile[] = [];
  let next = 0;
  const work = async () => {
    for (let file = plan.files[next]; file !== undefined; file = plan.files[next]) {
      next += 1;
      const bytes = await options.read(file.from);
      const created =
        bytes._tag === "Ok" ? await options.writer.createFile(file.to, bytes.value) : bytes;
      (created._tag === "Ok" ? written : failed).push(file);
      options.onProgress?.(written.length + failed.length, plan.files.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 1) }, work));
  const order = (list: PlannedFile[]) =>
    list.toSorted((a, b) => plan.files.indexOf(a) - plan.files.indexOf(b));
  return { written: order(written), failed: order(failed) };
};
