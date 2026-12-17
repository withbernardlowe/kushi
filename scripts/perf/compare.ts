// `pnpm perf:compare`: is the editor in the working tree slower than the
// anchor, the version in scripts/perf/anchor.txt? Builds the measurement
// page (apps/web/src/app/measurement/) from both, opens each in its own tab of one
// headless Chromium, and measures the core scenarios on both, interleaved,
// so the machine's speed and load cancel out of the ratio. Fails when a
// scenario's median is more than 1.2 times the anchor's. CI runs the same
// command. See docs/agents/testing.md (版本比較).
//
// The anchor's build is cached in node_modules/.cache/perf-compare/; it is
// built with this checkout's node_modules. A clone without the anchor's
// commit (a shallow checkout) fetches it from origin.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, chromium, type Page } from "playwright";
import {
  COMPOSITION_END,
  KEY,
  LONG_NOTE,
  PASSAGE,
  PASTE,
  SAMPLES,
  type Trigger,
  WARM_UP,
} from "../../packages/core/src/editor/core/performance-notes.ts";
import {
  ANCHOR_FILE,
  anchorOf,
  interleaved,
  judge,
  report,
  type ScenarioSamples,
  type Version,
} from "./comparison.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CACHE = join(ROOT, "node_modules", ".cache", "perf-compare");
const WEB = join("apps", "web");
const WEB_NODE_MODULES = join(ROOT, WEB, "node_modules");
const VITE = join(WEB_NODE_MODULES, "vite", "bin", "vite.js");

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const hasCommit = (hash: string): boolean => {
  try {
    git("cat-file", "-e", `${hash}^{commit}`);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether the checkout in `dir` is a pnpm workspace with the app in apps/web/;
 * anchors from before that split keep the app's source and config at the root.
 */
const isWorkspace = (dir: string): boolean =>
  existsSync(join(dir, WEB, "vite.measurement.config.ts"));

/** Builds the measurement page from the source in `dir` into `outDir`. */
const buildPage = (dir: string, outDir: string): void => {
  execFileSync(
    process.execPath,
    [VITE, "build", "--config", "vite.measurement.config.ts", "--outDir", outDir],
    { cwd: isWorkspace(dir) ? join(dir, WEB) : dir, stdio: ["ignore", "ignore", "inherit"] },
  );
};

/**
 * Gives the anchor's source in `source` this checkout's packages for the
 * app: the app's node_modules, except @kushi/core, which must be the
 * anchor's own (in its packages/core/).
 */
const linkNodeModules = async (source: string): Promise<void> => {
  if (!isWorkspace(source)) {
    await symlink(WEB_NODE_MODULES, join(source, "node_modules"), "junction");
    return;
  }
  const target = join(source, WEB, "node_modules");
  await mkdir(join(target, "@kushi"), { recursive: true });
  for (const entry of await readdir(WEB_NODE_MODULES)) {
    if (entry === "@kushi") continue;
    await symlink(join(WEB_NODE_MODULES, entry), join(target, entry), "junction");
  }
  await symlink(join(source, "packages", "core"), join(target, "@kushi", "core"), "junction");
};

/** The anchor's measurement page, built once and cached by commit. */
const buildAnchor = async (hash: string): Promise<string> => {
  const outDir = join(CACHE, `anchor-${hash}`);
  if (existsSync(join(outDir, "index.html"))) return outDir;
  if (!hasCommit(hash)) git("fetch", "--depth=1", "origin", hash);
  const source = await mkdtemp(join(tmpdir(), "kushi-anchor-"));
  try {
    const archive = join(source, "anchor.tar");
    git("archive", "--format=tar", "-o", archive, hash);
    execFileSync("tar", ["-xf", archive, "-C", source]);
    await linkNodeModules(source);
    buildPage(source, outDir);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
  return outDir;
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/**
 * Drives one tab the same way whichever version it shows, through the
 * page's `kushiMeasurement` interface. What it measures is what
 * apps/web/src/editor/view/performance-testing.ts measures: from the start event's
 * timeStamp until the editor has handled it and layout is forced, plus the
 * editor's work on the selectionchange events that follow.
 */
const DRIVER = `
window.kushiDriver = (() => {
  let element;
  let finish;
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  return {
    async mount(text, files) {
      element = window.kushiMeasurement.mount(text, files);
      await document.fonts.ready;
      await settle();
    },
    async placeCaret(line, column) {
      window.kushiMeasurement.placeCaret(line, column);
      await settle();
    },
    settle,
    start(startsOn, handledOn) {
      let start;
      let handled;
      let selectionWork = 0;
      let selectionStart = 0;
      const onStart = (event) => {
        start ??= event.timeStamp;
      };
      const onHandled = () => {
        if (start === undefined || handled !== undefined) return;
        element.getBoundingClientRect();
        handled = performance.now() - start;
      };
      const onSelectionStart = () => {
        selectionStart = performance.now();
      };
      const onSelectionEnd = () => {
        if (handled === undefined) return;
        element.getBoundingClientRect();
        selectionWork += performance.now() - selectionStart;
      };
      window.addEventListener(startsOn, onStart, { capture: true });
      window.addEventListener(handledOn, onHandled);
      window.addEventListener("selectionchange", onSelectionStart, { capture: true });
      document.addEventListener("selectionchange", onSelectionEnd);
      finish = async () => {
        await settle();
        window.removeEventListener(startsOn, onStart, { capture: true });
        window.removeEventListener(handledOn, onHandled);
        window.removeEventListener("selectionchange", onSelectionStart, { capture: true });
        document.removeEventListener("selectionchange", onSelectionEnd);
        if (handled === undefined) throw new Error("the editor never handled " + handledOn);
        return handled + selectionWork;
      };
    },
    finish: () => finish(),
  };
})();
`;

/** A call into the driver; `args` are passed as JSON. */
const call = (page: Page, method: string, ...args: unknown[]): Promise<unknown> =>
  page.evaluate(`kushiDriver.${method}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`);

/** Opens `outDir`'s measurement page in a tab of its own, served from localhost by Playwright itself. */
const openPage = async (context: BrowserContext, outDir: string): Promise<Page> => {
  // localhost is a secure context, so the page may use the clipboard; nothing listens there.
  const origin = "http://localhost";
  await context.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(outDir, path === "/" ? "index.html" : path);
    if (!existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      body: await readFile(file),
    });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  await page.waitForFunction("window.kushiMeasurement !== undefined");
  await page.evaluate(DRIVER);
  return page;
};

type Scenario = {
  readonly name: string;
  readonly trigger: Trigger;
  /** Mounts the note and places the caret. */
  readonly setUp: (page: Page) => Promise<void>;
  /** The input measured. */
  readonly act: (page: Page) => Promise<void>;
  /** Runs after each sample, unmeasured. */
  readonly undo?: (page: Page) => Promise<void>;
};

const NOTE_LINES = LONG_NOTE.split("\n");

/** A body line near the middle of the long note, with the caret in the middle of it. */
const MIDDLE = (() => {
  let line = Math.floor(NOTE_LINES.length / 2);
  while ((NOTE_LINES[line] ?? "").length < 20) line++;
  return { line, column: Math.floor((NOTE_LINES[line] ?? "").length / 2) };
})();

/** The files listed for the link suggestions: a thousand, many with an m. */
const FILES = Array.from(
  { length: 1_000 },
  (_, index) =>
    `${["日記", "專案", "讀書"][index % 3]}/${["會議記錄", "Meeting notes", "想法", "memo"][index % 4]} ${index}.md`,
);

const inTheMiddle = async (page: Page, files: readonly string[] = []): Promise<void> => {
  await call(page, "mount", LONG_NOTE, files);
  await call(page, "placeCaret", MIDDLE.line, MIDDLE.column);
};

/** The core scenarios, all in the 10,000-character note. */
const SCENARIOS: readonly Scenario[] = [
  {
    name: "typing at the start",
    trigger: KEY,
    setUp: async (page) => {
      await call(page, "mount", LONG_NOTE, []);
      await call(page, "placeCaret", 0, 0);
    },
    act: (page) => page.keyboard.press("a"),
  },
  {
    name: "typing in the middle",
    trigger: KEY,
    setUp: (page) => inTheMiddle(page),
    act: (page) => page.keyboard.press("a"),
  },
  {
    name: "ending a composition",
    trigger: COMPOSITION_END,
    setUp: (page) => inTheMiddle(page),
    act: async (page) => {
      const session = await page.context().newCDPSession(page);
      for (const text of ["ㄅ", "筆"]) {
        await session.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      }
      await session.send("Input.insertText", { text: "筆" });
      await session.detach();
    },
  },
  {
    name: "a line break",
    trigger: KEY,
    setUp: (page) => inTheMiddle(page),
    act: (page) => page.keyboard.press("Enter"),
  },
  {
    name: "pasting a passage",
    trigger: PASTE,
    setUp: async (page) => {
      await inTheMiddle(page);
      await page.evaluate(`navigator.clipboard.writeText(${JSON.stringify(PASSAGE)})`);
    },
    act: (page) => page.keyboard.press("ControlOrMeta+V"),
  },
  {
    name: "typing after [[",
    trigger: KEY,
    setUp: async (page) => {
      await inTheMiddle(page, FILES);
      await page.keyboard.type("[[");
      await call(page, "settle");
    },
    act: (page) => page.keyboard.press("m"),
    undo: (page) => page.keyboard.press("Backspace"),
  },
];

const sample = async (page: Page, scenario: Scenario): Promise<number> => {
  await call(page, "start", scenario.trigger.startsOn, scenario.trigger.handledOn);
  await scenario.act(page);
  const work = await call(page, "finish");
  if (typeof work !== "number") throw new Error(`the page measured ${JSON.stringify(work)}`);
  await scenario.undo?.(page);
  await call(page, "settle");
  return work;
};

const measureAll = async (pages: Readonly<Record<Version, Page>>): Promise<ScenarioSamples[]> => {
  const results: ScenarioSamples[] = [];
  for (const scenario of SCENARIOS) {
    for (const page of Object.values(pages)) {
      await page.bringToFront();
      await scenario.setUp(page);
    }
    const samples: Record<Version, number[]> = { anchor: [], current: [] };
    for (const [round, order] of interleaved(WARM_UP + SAMPLES).entries()) {
      for (const version of order) {
        await pages[version].bringToFront();
        const work = await sample(pages[version], scenario);
        if (round >= WARM_UP) samples[version].push(work);
      }
    }
    results.push({ scenario: scenario.name, ...samples });
    process.stderr.write(".");
  }
  process.stderr.write("\n");
  return results;
};

const main = async (): Promise<void> => {
  const started = performance.now();
  const anchor = anchorOf(await readFile(join(ROOT, ANCHOR_FILE), "utf8"));
  if (anchor === undefined) {
    throw new Error(`${ANCHOR_FILE} must hold one full commit hash besides # comments.`);
  }
  await mkdir(CACHE, { recursive: true });
  process.stderr.write(
    `Building the measurement page from ${anchor.slice(0, 7)} and the working tree…\n`,
  );
  const anchorDir = await buildAnchor(anchor);
  const currentDir = join(CACHE, "current");
  buildPage(ROOT, currentDir);

  // Playwright's Chromium for Windows is x64 only; on Windows on ARM use the native Edge (see vitest.config.ts).
  const browser = await chromium.launch(
    process.platform === "win32" && process.arch === "arm64" ? { channel: "msedge" } : {},
  );
  try {
    const pages = {
      anchor: await openPage(await browser.newContext(), anchorDir),
      current: await openPage(await browser.newContext(), currentDir),
    };
    process.stderr.write(`Measuring ${SCENARIOS.length} scenarios`);
    const verdicts = judge(await measureAll(pages));
    const text = report(verdicts, anchor.slice(0, 7));
    const seconds = ((performance.now() - started) / 1000).toFixed(0);
    const slower = verdicts.some((verdict) => verdict.slower);
    (slower ? process.stderr : process.stdout).write(`${text}\n(${seconds} s)\n`);
    process.exitCode = slower ? 1 : 0;
  } finally {
    await browser.close();
  }
};

if (import.meta.main) await main();
