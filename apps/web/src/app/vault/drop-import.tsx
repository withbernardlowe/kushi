import {
  createContext,
  type DragEvent,
  type ReactNode,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";
import { stampOf } from "@kushi/core/core/saving/conflict-copy.ts";
import { nameOf, type NotePath, type VaultEntry } from "@kushi/core/core/vault/index.ts";
import { match, panic } from "@kushi/core/lib/result/index.ts";
import { failureOf, folderAt } from "@kushi/core/sync/diagnostics/index.ts";
import { SIZE_LIMITS } from "@kushi/core/sync/index.ts";
import { type DroppedEntry, isDroppedEntry } from "../../adapters/dropped-entries.ts";
import { remoteOf } from "../../adapters/remote-vault.ts";
import { useNotices } from "../notice/notices.ts";
import { ImportDialog } from "./import-dialog.tsx";
import { useImportRun } from "./import-progress.ts";
import {
  importInto,
  importNotice,
  type PendingImport,
  readDrop,
  shownFolder,
  sourceText,
} from "./importing.ts";
import { useRecorder } from "./recording.ts";
import { useSaving } from "./saving-context.ts";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** How many files an import into a vault on a server sends at once. */
const SERVER_IMPORT_CONCURRENCY = 4;

/** What the confirmation shows until the vault is first listed. */
const NOTHING_LISTED: readonly VaultEntry[] = [];

/** Told the folder an import goes into (the root when undefined) as it starts. */
type OnImport = (target: NotePath | undefined) => void;

/** Reads what was dropped on `folder`, asks, and imports it. */
type ImportDrop = (
  dropped: readonly DroppedEntry[],
  folder: NotePath | undefined,
  onImport: OnImport | undefined,
) => void;

const ImportDropContext = createContext<ImportDrop | undefined>(undefined);

/**
 * Imports what is dropped on the sidebar: the confirmation, then the import
 * itself. It is around the whole sidebar, so a drop still being read keeps
 * its confirmation when the note list and the file tree are switched.
 */
export const DropImport = (props: { readonly children: ReactNode }) => {
  const vault = useVault();
  const listing = useVaultListing();
  const entries = useSyncExternalStore(listing.subscribe, listing.tree) ?? NOTHING_LISTED;
  const notices = useNotices();
  const { clock } = useSaving();
  const importRun = useImportRun();
  const recorder = useRecorder();
  /** A drop read and waiting for its confirmation, and the folder it was dropped on. */
  const [importing, setImporting] = useState<
    | {
        readonly pending: PendingImport;
        readonly target: NotePath | undefined;
        readonly onImport: OnImport | undefined;
      }
    | undefined
  >(undefined);

  const importDrop: ImportDrop = (dropped, folder, onImport) => {
    const reading = recorder.start("FilesImported");
    void readDrop(vault, dropped, folder).then((read) =>
      match(read, {
        Ok: ({ value }) => setImporting({ pending: value, target: folder, onImport }),
        Err: ({ error }) => {
          reading.end({
            outcome: "failed",
            ...failureOf(error),
            ...(folder === undefined ? {} : { path: folderAt(folder) }),
            files: 0,
            failed: dropped.length,
            skipped: 0,
            bytes: 0,
          });
          notices.show({
            key: "import-unreadable",
            tone: "warn",
            text: `讀不到「${nameOf(error.path)}」，沒有匯入。`,
            actions: [{ label: "關閉", run: () => notices.dismiss("import-unreadable") }],
          });
        },
      }),
    );
  };

  /**
   * Imports the confirmed drop into `target` in the background, the sync
   * status telling how far it has come. The vault is listed again as files
   * come in, so what came in is on screen.
   */
  const startImport = (target: NotePath | undefined) => {
    const confirmed = importing;
    setImporting(undefined);
    if (confirmed === undefined) return;
    const at = clock.now();
    confirmed.onImport?.(target);
    const source = sourceText(confirmed.pending);
    // One listing at a time while files come in; the last one comes after the import.
    let listingNow = false;
    const onProgress = (done: number, total: number) => {
      importRun.set({ source, done, total });
      if (done === 0 || listingNow) return;
      listingNow = true;
      void listing.list().finally(() => {
        listingNow = false;
      });
    };
    const remote = remoteOf(vault);
    void importInto(vault, confirmed.pending, target, at, {
      // On a server each file is a request: a few at a time.
      concurrency: remote === undefined ? 1 : SERVER_IMPORT_CONCURRENCY,
      onProgress,
      recorder,
      // Straight to a server, a file too large is held back before it is sent;
      // synced to a folder on this computer, it goes into the folder, and the
      // sync tells it apart.
      ...(remote !== undefined && remote.localFolder === undefined ? { limits: SIZE_LIMITS } : {}),
    }).then(async (done) => {
      await listing.list();
      importRun.set(undefined);
      notices.show(
        importNotice(done, shownFolder(vault.name, target), stampOf(at), () =>
          notices.dismiss("import-done"),
        ),
      );
    });
  };

  return (
    <ImportDropContext value={importDrop}>
      {props.children}
      <ImportDialog
        pending={importing?.pending}
        target={importing?.target}
        vaultName={vault.name}
        entries={entries}
        onImport={startImport}
        onClose={() => setImporting(undefined)}
      />
    </ImportDropContext>
  );
};

/** Where files dragged in would go: a folder (undefined for the root) and how far down its row is. */
export type DropPlace = { readonly folder: NotePath | undefined; readonly top: number };

const ROOT: DropPlace = { folder: undefined, top: 0 };

/** Files dragged in from the computer, which are imported; not a link or text dragged about. */
const carriesFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes("Files");

/**
 * Has an element take files dragged in from the computer: spread `handlers`
 * on it, and light what `dropAt`, undefined while nothing is over it, says
 * would take them. `placeAt` gives the place for what the drag is over, the
 * root when left out.
 */
export const useDropTarget = (
  options: {
    readonly placeAt?: (over: EventTarget) => DropPlace;
    readonly onImport?: OnImport;
  } = {},
) => {
  const importDrop =
    useContext(ImportDropContext) ?? panic("useDropTarget outside the sidebar's DropImport");
  const [dropAt, setDropAt] = useState<DropPlace | undefined>(undefined);
  const placeAt = (over: EventTarget) => options.placeAt?.(over) ?? ROOT;

  const onDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const next = placeAt(event.target);
    if (dropAt === undefined || next.folder !== dropAt.folder || next.top !== dropAt.top) {
      setDropAt(next);
    }
  };

  const onDragLeave = (event: DragEvent) => {
    const { relatedTarget } = event;
    const stillIn = relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget);
    if (!stillIn) setDropAt(undefined);
  };

  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setDropAt(undefined);
    const { folder } = placeAt(event.target);
    // The entries are only there while the drop event is being handled.
    const dropped: DroppedEntry[] = Array.from(event.dataTransfer.items).flatMap((item) => {
      const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
      return isDroppedEntry(entry) ? [entry] : [];
    });
    if (dropped.length > 0) importDrop(dropped, folder, options.onImport);
  };

  return { dropAt, handlers: { onDragEnter: onDragOver, onDragOver, onDragLeave, onDrop } };
};

/**
 * 匯入到「〈目錄〉」 at the end of the row of the folder files would go to; for
 * the root, the vault's name at the top, in sight however far it is scrolled.
 */
export const DropLabel = (props: { readonly at: DropPlace }) => {
  const vault = useVault();
  const { folder, top } = props.at;
  if (folder === undefined) {
    return (
      <div className="drop-label-root">
        <span className="drop-label">匯入到「{vault.name}」</span>
      </div>
    );
  }
  return (
    <span className="drop-label" style={{ insetBlockStart: top }}>
      匯入到「{nameOf(folder)}」
    </span>
  );
};
