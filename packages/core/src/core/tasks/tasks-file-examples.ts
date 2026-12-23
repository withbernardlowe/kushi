/**
 * A tasks file as each version of the format wrote it, by version, for the
 * tests: every one must stay readable (`upgrades.ts` says how to add one).
 * Once released, an example is never changed.
 */
export const tasksFileExamples: Readonly<Record<number, string>> = {
  1: `{
  "version": 1,
  "tasks": [
    {"id":"t-hotel","title":"訂京都的旅館","status":"open","day":"2026-12-28","changes":[{"id":"c-1","at":"2026-12-23T09:00:00.000Z","set":{"title":"訂旅館","status":"open","day":"2026-12-24"}},{"id":"c-2","at":"2026-12-24T21:00:00.000Z","set":{"day":"2026-12-28"}},{"id":"c-3","at":"2026-12-25T08:00:00.000Z","set":{"title":"訂京都的旅館"}}]},
    {"id":"t-books","title":"還讀書會的書","status":"done","day":null,"changes":[{"id":"c-4","at":"2026-12-20T09:00:00.000Z","set":{"title":"還讀書會的書","status":"open","day":null}},{"id":"c-5","at":"2026-12-22T09:00:00.000Z","set":{"status":"done"}}]},
    {"id":"t-typo","title":"打錯的","status":"open","day":null,"deleted":true,"changes":[{"id":"c-6","at":"2026-12-20T10:00:00.000Z","set":{"title":"打錯的","status":"open","day":null}},{"id":"c-7","at":"2026-12-20T10:01:00.000Z","set":{"deleted":true}}]}
  ]
}
`,
};
