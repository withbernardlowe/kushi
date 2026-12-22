import { expect, test } from "vitest";
import { childPath, type Vault } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createVaultListing } from "./vault-listing.ts";

const PATH = childPath(undefined, "a.md");
const WRITTEN = { token: "written" };

/** A listing of a vault with one note, modified at 1; `hold` keeps the next listing from ending. */
const listingOfOne = () => {
  const vault = createMemoryVault({ name: "v", files: { "a.md": "" } }, () => 1);
  let gate: PromiseWithResolvers<void> | undefined;
  const held: Vault = {
    ...vault,
    listTree: async () => {
      const listed = await vault.listTree();
      await gate?.promise;
      return listed;
    },
  };
  const hold = () => {
    const holding = Promise.withResolvers<void>();
    gate = holding;
    return () => {
      gate = undefined;
      holding.resolve();
    };
  };
  const listing = createVaultListing(held);
  return {
    listing,
    hold,
    modifiedAt: () => listing.noteListFiles()?.map((file) => file.modifiedAt),
  };
};

test("a note written shows its new time without listing the vault, telling only who follows the times", async () => {
  const { listing } = listingOfOne();
  await listing.list();
  const told: string[] = [];
  listing.subscribe(() => told.push("listed"));
  listing.subscribeNoteListFiles(() => told.push("files"));
  listing.written(PATH, 5, WRITTEN);
  expect(listing.noteListFiles()).toEqual([
    { kind: "file", name: "a.md", path: "a.md", modifiedAt: 5, version: WRITTEN },
  ]);
  expect(told).toEqual(["files"]);
});

test("a listing under way when a note is written does not take its time back", async () => {
  const { listing, hold, modifiedAt } = listingOfOne();
  await listing.list();
  const release = hold();
  const under = listing.list();
  listing.written(PATH, 5, WRITTEN);
  release();
  await under;
  expect(modifiedAt()).toEqual([5]);
});

test("a listing started after a note is written gives the vault's own time", async () => {
  const { listing, modifiedAt } = listingOfOne();
  await listing.list();
  listing.written(PATH, 5, WRITTEN);
  await listing.list();
  expect(modifiedAt()).toEqual([1]);
});

test("the folders are every one of the vault, those with no notes included", async () => {
  const vault = createMemoryVault({
    name: "v",
    files: { "a/b/c.md": "", "圖片/d.png": "" },
    folders: ["空的"],
  });
  const listing = createVaultListing(vault);
  expect(listing.folders()).toBeUndefined();
  await listing.list();
  expect(listing.folders()?.toSorted()).toEqual(["a", "a/b", "圖片", "空的"].toSorted());
});
