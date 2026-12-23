import { afterEach, describe, expect, test, vi } from "vitest";
import {
  describeVaultContract,
  notePath,
  type VaultSeed,
} from "@kushi/core/core/vault/vault-contract.ts";
import { moveToTrash } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { fileSystemVault } from "./file-system-vault.ts";

// The origin private file system gives real FileSystemDirectoryHandles in
// Chromium and Firefox alike, with no directory picker to click through.
const scratch = async (): Promise<FileSystemDirectoryHandle> =>
  (await navigator.storage.getDirectory()).getDirectoryHandle("vault-tests", { create: true });

afterEach(async () => {
  vi.restoreAllMocks();
  await (await navigator.storage.getDirectory()).removeEntry("vault-tests", { recursive: true });
});

const folderAt = async (
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
): Promise<FileSystemDirectoryHandle> => {
  let folder = root;
  for (const segment of segments)
    folder = await folder.getDirectoryHandle(segment, { create: true });
  return folder;
};

const writeBytes = async (root: FileSystemDirectoryHandle, path: string, bytes: BufferSource) => {
  const segments = path.split("/");
  const name = segments.pop() ?? panic("empty path");
  const folder = await folderAt(root, segments);
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(bytes);
  await writable.close();
};

const seedFolder = async (seed: VaultSeed): Promise<FileSystemDirectoryHandle> => {
  const root = await (await scratch()).getDirectoryHandle(seed.name, { create: true });
  for (const [path, content] of Object.entries(seed.files)) {
    await writeBytes(
      root,
      path,
      typeof content === "string" ? new TextEncoder().encode(content) : content,
    );
  }
  for (const folder of seed.folders ?? []) await folderAt(root, folder.split("/"));
  return root;
};

describeVaultContract(async (seed) => fileSystemVault(await seedFolder(seed)));

test("the version is the file's modification time and size", async () => {
  const root = await seedFolder({ name: "v", files: { "a.md": "abc" } });
  const file = await (await root.getFileHandle("a.md")).getFile();
  const result = await fileSystemVault(root).readNote(notePath("a.md"));
  expect(result._tag === "Ok" && result.value.version).toEqual({
    token: `${file.lastModified}:3`,
  });
});

/**
 * `folder` as macOS and Windows have it: names that differ only in case, or
 * in Unicode form, are one file. OPFS tells them apart on every system, so
 * this wraps it, giving the entry already there for such a name.
 */
const caseInsensitive = (folder: FileSystemDirectoryHandle): FileSystemDirectoryHandle => {
  const inner = new WeakMap<object, FileSystemDirectoryHandle>();
  const wrap = (handle: FileSystemDirectoryHandle): FileSystemDirectoryHandle => {
    const key = (name: string) => name.normalize("NFC").toLowerCase();
    const nameThere = async (name: string) => {
      for await (const each of handle.keys()) if (key(each) === key(name)) return each;
      return name;
    };
    const wrapped: FileSystemDirectoryHandle = new Proxy(handle, {
      get: (target, property) => {
        if (property === "getDirectoryHandle") {
          return async (name: string, options?: FileSystemGetDirectoryOptions) =>
            wrap(await target.getDirectoryHandle(await nameThere(name), options));
        }
        if (property === "getFileHandle") {
          return async (name: string, options?: FileSystemGetFileOptions) => {
            const file = await target.getFileHandle(await nameThere(name), options);
            return new Proxy(file, {
              get: (of, each) => {
                if (each === "move") {
                  return async (to: FileSystemDirectoryHandle, as: string) => {
                    const real = inner.get(to) ?? to;
                    // Over what is there under any case, unless that is this file.
                    for await (const [there, entry] of real.entries()) {
                      if (key(there) === key(as) && !(await entry.isSameEntry(of))) {
                        await real.removeEntry(there);
                      }
                    }
                    await of.move(real, as);
                  };
                }
                const value: unknown = Reflect.get(of, each, of);
                return typeof value === "function"
                  ? (...args: unknown[]): unknown => Reflect.apply(value, of, args)
                  : value;
              },
            });
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    inner.set(wrapped, handle);
    return wrapped;
  };
  return wrap(folder);
};

describe("on a file system that does not tell names apart by case", () => {
  const textIn = async (root: FileSystemDirectoryHandle, path: string) => {
    const read = await fileSystemVault(root).readNote(notePath(path));
    return read._tag === "Ok" ? read.value.text : undefined;
  };

  test("Idea.md, then idea.md, deleted: both are in .trash/", async () => {
    const root = await seedFolder({ name: "v", files: { "Idea.md": "一" } });
    const vault = fileSystemVault(caseInsensitive(root));
    expect((await moveToTrash(vault, notePath("Idea.md")))._tag).toBe("Ok");
    expect((await vault.createNote(notePath("idea.md"), "二"))._tag).toBe("Ok");
    expect((await moveToTrash(vault, notePath("idea.md")))._tag).toBe("Ok");
    expect(await textIn(root, ".trash/Idea.md")).toBe("一");
    expect(await textIn(root, ".trash/idea 2.md")).toBe("二");
  });

  test("a new file does not take the place of one whose name differs in case", async () => {
    const root = await seedFolder({ name: "v", files: { "Idea.md": "一" } });
    const vault = fileSystemVault(caseInsensitive(root));
    const exists = { error: { _tag: "AlreadyExists" } };
    expect(await vault.createNote(notePath("idea.md"), "二")).toMatchObject(exists);
    expect(
      await vault.createFile(notePath("idea.md"), new TextEncoder().encode("二")),
    ).toMatchObject(exists);
    expect(await textIn(root, "Idea.md")).toBe("一");
  });

  test("a rename that changes only the case goes through", async () => {
    const root = await seedFolder({ name: "v", files: { "日記/Idea.md": "一" } });
    const vault = fileSystemVault(caseInsensitive(root));
    const version = await vault.readVersion(notePath("日記/Idea.md"));
    if (version._tag === "Err") return panic("no version", version.error);
    const moved = await vault.moveFile(
      notePath("日記/Idea.md"),
      notePath("日記/idea.md"),
      version.value,
    );
    expect(moved._tag).toBe("Ok");
    expect(await textIn(root, "日記/idea.md")).toBe("一");
    return undefined;
  });
});

describe("the tasks file, which Kushi's tabs all write", () => {
  const TASKS = notePath(".kushi/tasks.json");
  const seeded = async (text?: string) =>
    seedFolder({ name: "v", files: text === undefined ? {} : { [TASKS]: text } });
  const textIn = async (root: FileSystemDirectoryHandle) => {
    const read = await fileSystemVault(root).readNote(TASKS);
    return read._tag === "Ok" ? read.value.text : panic("no tasks file", read.error);
  };

  test("changed to another text of the same size at the same time is still seen as changed", async () => {
    vi.spyOn(File.prototype, "lastModified", "get").mockReturnValue(1000);
    const root = await seeded("open");
    const vault = fileSystemVault(root);
    const read = await vault.readNote(TASKS);
    if (read._tag === "Err") return panic("not readable", read.error);
    await writeBytes(root, TASKS, new TextEncoder().encode("done"));
    const written = await vault.writeNote(TASKS, "mine", read.value.version);
    expect(written).toMatchObject({ _tag: "Err", error: { _tag: "ChangedOutside" } });
    expect(await textIn(root)).toBe("done");
    return undefined;
  });

  test("written by two tabs at once is written by one of them, and the other is told", async () => {
    const root = await seeded("[]");
    const tabs = [fileSystemVault(root), fileSystemVault(root)];
    const outcomes = await Promise.all(
      tabs.map(async (vault, index) => {
        const read = await vault.readNote(TASKS);
        if (read._tag === "Err") return panic("not readable", read.error);
        return vault.writeNote(TASKS, `tab ${index}`, read.value.version);
      }),
    );
    expect(outcomes.map(({ _tag }) => _tag).toSorted()).toEqual(["Err", "Ok"]);
    expect(await textIn(root)).toBe(`tab ${outcomes.findIndex(({ _tag }) => _tag === "Ok")}`);
  });

  test("made by two tabs at once is made by one of them, and the other is told", async () => {
    const root = await seeded();
    const outcomes = await Promise.all(
      [0, 1].map((index) => fileSystemVault(root).createNote(TASKS, `tab ${index}`)),
    );
    expect(outcomes.map(({ _tag }) => _tag).toSorted()).toEqual(["Err", "Ok"]);
    expect(await textIn(root)).toBe(`tab ${outcomes.findIndex(({ _tag }) => _tag === "Ok")}`);
  });

  test("has the version it was read at until it is written", async () => {
    const vault = fileSystemVault(await seeded("一"));
    const read = await vault.readNote(TASKS);
    if (read._tag === "Err") return panic("not readable", read.error);
    expect(await vault.readVersion(TASKS)).toEqual({ _tag: "Ok", value: read.value.version });
    const written = await vault.writeNote(TASKS, "二", read.value.version);
    if (written._tag === "Err") return panic("not written", written.error);
    expect(await vault.readVersion(TASKS)).toEqual({ _tag: "Ok", value: written.value });
    expect(written.value).not.toEqual(read.value.version);
    return undefined;
  });
});
