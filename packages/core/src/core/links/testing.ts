import { childPath, type VaultEntry } from "../vault/index.ts";

/** A tree holding a file at each of `paths`, with the folders above them. */
export const treeOf = (paths: readonly string[], parent = ""): VaultEntry[] => {
  const files = paths.filter((path) => !path.includes("/"));
  const folders = [...new Set(paths.flatMap((path) => path.split("/").slice(0, -1).slice(0, 1)))];
  return [
    ...files.map((name): VaultEntry => ({
      kind: "file",
      name,
      path: childPath(undefined, parent + name),
    })),
    ...folders.map((name): VaultEntry => ({
      kind: "folder",
      name,
      path: childPath(undefined, parent + name),
      children: treeOf(
        paths
          .filter((path) => path.startsWith(`${name}/`))
          .map((path) => path.slice(name.length + 1)),
        `${parent + name}/`,
      ),
    })),
  ];
};
