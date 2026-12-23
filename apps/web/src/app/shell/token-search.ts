import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { VaultFiles } from "@kushi/core/core/links/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import {
  parsePathToken,
  type PathKey,
  type PathToken,
  pathToken,
} from "@kushi/core/sync/diagnostics/index.ts";
import { placeOf } from "../../adapters/remote-vault.ts";
import { useVault } from "../vault/vault-context.ts";

/** The file's path token (路徑代號) `query` is, all of it; undefined for any other text. */
const fileTokenIn = (query: string): PathToken | undefined => {
  // A phone's keyboard starts it with a capital.
  const token = parsePathToken(query.trim().toLowerCase());
  return token?.startsWith("f-") === true ? token : undefined;
};

/** How long the search works before it lets the page do something else, in milliseconds. */
const SLICE_MS = 30;

/**
 * The files of `files` whose token is `token`: more than one hardly ever.
 * Making a token is slow enough to notice over a large vault, so it lets the
 * page go on in between; it stops once `live` says no.
 */
const filesWithToken = async (
  files: VaultFiles,
  key: PathKey,
  token: PathToken,
  live: () => boolean,
): Promise<readonly NotePath[]> => {
  const found: NotePath[] = [];
  let until = performance.now() + SLICE_MS;
  for (const { path } of files.targets) {
    if (performance.now() > until) {
      await new Promise((resolve) => setTimeout(resolve));
      if (!live()) return found;
      until = performance.now() + SLICE_MS;
    }
    if (pathToken(key, "file", path) === token) found.push(path);
  }
  return found;
};

export type TokenSearch =
  /** What is typed is no file's token. */
  | { readonly _tag: "NoToken" }
  | { readonly _tag: "Searching" }
  /** The files of that token in the vault now; none when there are none, or this device has no key. */
  | { readonly _tag: "Searched"; readonly paths: readonly NotePath[] };

/**
 * The files of the open vault that `query` is the path token of, so that a
 * person told `f-…` from the Diagnostic Log (診斷紀錄) learns which file it is.
 * Nothing is computed until a whole token is typed.
 */
export const useTokenSearch = (query: string, files: VaultFiles | undefined): TokenSearch => {
  const { diagnostics } = useRouteContext({ from: "__root__" });
  const vault = useVault();
  const token = fileTokenIn(query);
  const [searched, setSearched] = useState<{
    readonly token: PathToken;
    readonly paths: readonly NotePath[];
  }>();

  useEffect(() => {
    if (token === undefined || files === undefined) return undefined;
    let live = true;
    void (async () => {
      const key = await diagnostics.pathKey(placeOf(vault));
      const paths =
        key === undefined || !live ? [] : await filesWithToken(files, key, token, () => live);
      if (live) setSearched({ token, paths });
    })();
    return () => {
      live = false;
    };
  }, [token, files, vault, diagnostics]);

  if (token === undefined) return { _tag: "NoToken" };
  return searched?.token === token
    ? { _tag: "Searched", paths: searched.paths }
    : { _tag: "Searching" };
};
