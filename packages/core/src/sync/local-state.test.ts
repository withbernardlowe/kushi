// The format of a Local Copy's `.kushi/local/`, shared by the CLI and the
// app. The texts below are what the CLI writes; a change that breaks them
// breaks a folder one of the two has bound for the other.
import { expect, test } from "vitest";
import {
  EMPTY_LOCAL_SYNC_STATE,
  localStateText,
  parseLocalBinding,
  parseLocalSyncState,
} from "./local-state.ts";

const BINDING_TEXT = `{
  "server": "https://kushi.example.com",
  "vault": "vault-1"
}
`;

const STATE_TEXT = `{
  "cursor": "c-42",
  "base": {
    "files": {
      "a.md": "aaa",
      "img/b.png": "bbb"
    },
    "folders": [
      "img"
    ]
  },
  "skipped": [
    {
      "path": "CON.md",
      "reason": "cannotHold",
      "detail": "Windows"
    }
  ],
  "reports": {
    "reported": [
      {
        "path": "錄影.mp4",
        "reason": "TooLarge"
      }
    ],
    "unsent": [
      {
        "id": "r-1",
        "at": 1765328700000,
        "event": {
          "type": "unsynced",
          "path": "錄影.mp4",
          "reason": {
            "_tag": "TooLarge",
            "size": 300,
            "limit": 100
          },
          "keptIn": "筆記"
        }
      }
    ]
  },
  "unsentConflictCopies": {
    "a（Kushi 衝突 12-10 09.05）.md": "a.md"
  },
  "modifiedAt": {
    "a.md": 1765328600000
  }
}
`;

test("a binding reads from and writes to the CLI's text", () => {
  const binding = parseLocalBinding(JSON.parse(BINDING_TEXT));

  expect(binding).toEqual({ server: "https://kushi.example.com", vault: "vault-1" });
  expect(localStateText({ server: "https://kushi.example.com", vault: "vault-1" })).toBe(
    BINDING_TEXT,
  );
});

test("a sync state reads from and writes to the CLI's text", () => {
  const state = parseLocalSyncState(JSON.parse(STATE_TEXT));

  expect(state).toEqual({
    cursor: "c-42",
    base: { files: { "a.md": "aaa", "img/b.png": "bbb" }, folders: ["img"] },
    skipped: [{ path: "CON.md", reason: "cannotHold", detail: "Windows" }],
    reports: {
      reported: [{ path: "錄影.mp4", reason: "TooLarge" }],
      unsent: [
        {
          id: "r-1",
          at: 1765328700000,
          event: {
            type: "unsynced",
            path: "錄影.mp4",
            reason: { _tag: "TooLarge", size: 300, limit: 100 },
            keptIn: "筆記",
          },
        },
      ],
    },
    unsentConflictCopies: { "a（Kushi 衝突 12-10 09.05）.md": "a.md" },
    modifiedAt: { "a.md": 1765328600000 },
  });
  expect(state === undefined ? "" : localStateText(state)).toBe(STATE_TEXT);
});

test("a sync state from before reports were kept has reported nothing, no copy to mark, and no times", () => {
  const state = parseLocalSyncState({ cursor: "c", base: { files: {}, folders: [] } });

  expect(state?.reports).toEqual({ reported: [], unsent: [] });
  expect(state?.unsentConflictCopies).toEqual({});
  expect(state?.modifiedAt).toEqual({});
});

test("what is not a binding or a sync state is undefined", () => {
  expect(parseLocalBinding({ server: "x" })).toBeUndefined();
  expect(parseLocalBinding("binding")).toBeUndefined();
  expect(parseLocalSyncState({ cursor: "c" })).toBeUndefined();
});

test("a state before the first sync has no cursor and nothing in its base", () => {
  expect(parseLocalSyncState(JSON.parse(localStateText(EMPTY_LOCAL_SYNC_STATE)))).toEqual(
    EMPTY_LOCAL_SYNC_STATE,
  );
});
