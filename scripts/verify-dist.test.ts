import { describe, expect, test } from "vitest";
import { findProblems } from "./verify-dist.ts";

const manifest = {
  name: "Kushi",
  start_url: "/",
  display: "standalone",
  icons: [
    { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
    { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
  ],
};

const installableDist = (): Map<string, string> =>
  new Map([
    [
      "index.html",
      '<script type="module" crossorigin src="/assets/index-abc.js"></script><link rel="manifest" href="/manifest.webmanifest">',
    ],
    ["assets/index-abc.js", "start()"],
    ["assets/index-abc.js.map", '{"version":3}'],
    ["manifest.webmanifest", JSON.stringify(manifest)],
    ["version.json", JSON.stringify({ commit: "4b23d6c0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6" })],
    ["sw.js", "precacheAndRoute([])"],
    ["pwa-192.png", ""],
    ["pwa-512.png", ""],
  ]);

describe("findProblems", () => {
  test("finds nothing in an installable build", () => {
    expect(findProblems(installableDist())).toEqual([]);
  });

  test("reports a missing service worker", () => {
    const dist = installableDist();
    dist.delete("sw.js");
    expect(findProblems(dist)).toEqual(["sw.js is missing"]);
  });

  test("reports an index.html that does not link the manifest", () => {
    const dist = installableDist();
    dist.set("index.html", "<title>Kushi</title>");
    expect(findProblems(dist)).toEqual(["index.html does not link manifest.webmanifest"]);
  });

  test("reports a missing version.json, which the app reads to tell whether it is out of date", () => {
    const dist = installableDist();
    dist.delete("version.json");
    expect(findProblems(dist)).toEqual(["version.json is missing"]);
  });

  test("reports a version.json without a commit", () => {
    const dist = installableDist();
    dist.set("version.json", JSON.stringify({ commit: "" }));
    expect(findProblems(dist)).toEqual(["version.json has no commit"]);
  });

  test("reports a missing manifest", () => {
    const dist = installableDist();
    dist.delete("manifest.webmanifest");
    expect(findProblems(dist)).toEqual(["manifest.webmanifest is missing"]);
  });

  test("reports a manifest that is not JSON", () => {
    const dist = installableDist();
    dist.set("manifest.webmanifest", "{");
    expect(findProblems(dist)).toEqual(["manifest.webmanifest is not valid JSON"]);
  });

  test("reports manifest fields Chrome needs to offer installation", () => {
    const dist = installableDist();
    dist.set("manifest.webmanifest", JSON.stringify({ display: "browser" }));
    expect(findProblems(dist)).toEqual([
      "manifest.webmanifest has no name",
      "manifest.webmanifest has no start_url",
      'manifest.webmanifest display is "browser", not standalone',
      "manifest.webmanifest has no 192x192 icon",
      "manifest.webmanifest has no 512x512 icon",
    ]);
  });

  test("reports an icon the manifest names but the build does not contain", () => {
    const dist = installableDist();
    dist.delete("pwa-512.png");
    expect(findProblems(dist)).toEqual(["icon pwa-512.png is missing"]);
  });

  test("reports dev-only code in the bundle: the agents' kushiDevEditor or the editor's snapshot module", () => {
    const dist = installableDist();
    dist.set("assets/index-abc.js", "globalThis.kushiDevEditor=e");
    dist.set(
      "assets/snapshot-def.js",
      "`The editor's screen disagrees with its model in ${n} places:`",
    );
    expect(findProblems(dist)).toEqual([
      "assets/index-abc.js contains dev-only code (kushiDevEditor)",
      "assets/snapshot-def.js contains dev-only code (the editor's snapshot module)",
    ]);
  });

  test("does not look for dev-only code outside the JavaScript", () => {
    const dist = installableDist();
    dist.set("notes.txt", "kushiDevEditor");
    expect(findProblems(dist)).toEqual([]);
  });

  test("reports a build without the source map `pnpm diagnostics` reads stacks with", () => {
    const dist = installableDist();
    dist.delete("assets/index-abc.js.map");
    expect(findProblems(dist)).toEqual(["assets/index-abc.js has no source map"]);
  });

  test("reports a source map the service worker precaches", () => {
    const dist = installableDist();
    dist.set("sw.js", 'precacheAndRoute([{url:"assets/index-abc.js.map",revision:null}])');
    expect(findProblems(dist)).toEqual(["sw.js precaches a source map (assets/index-abc.js.map)"]);
  });
});
