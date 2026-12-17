import { expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import type { VaultEntry } from "@kushi/core/core/vault/index.ts";
import { createSampleVault } from "@kushi/core/core/vault/sample-vault.ts";

const filesIn = (entries: readonly VaultEntry[]): string[] =>
  entries.flatMap((entry) => (entry.kind === "folder" ? filesIn(entry.children) : [entry.path]));

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

test("the sample vault lists real images that a browser can decode, 咖啡豆.jpg among them", async () => {
  const vault = createSampleVault();
  const listed = await vault.listTree();
  const images = filesIn(listed._tag === "Ok" ? listed.value : []).filter(
    (path) => (path.split(".").pop() ?? "") in IMAGE_TYPES,
  );
  expect(images).toContain("附件/咖啡豆.jpg");
  expect(images.length).toBeGreaterThan(1);
  for (const path of images) {
    const read = await vault.readBytes(notePath(path));
    const bytes = read._tag === "Ok" ? read.value : new Uint8Array();
    const type = IMAGE_TYPES[path.split(".").pop() ?? ""] ?? "";
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    expect({ path, decoded: bitmap.width > 0 && bitmap.height > 0 }).toEqual({
      path,
      decoded: true,
    });
  }
});
