import { env } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { migrate, schemaVersion, VAULT_MIGRATIONS, type Migration } from "./migrations.ts";

/** A vault of its own: storage is shared by every test in this file. */
const newVault = () => env.VAULT.get(env.VAULT.idFromName(crypto.randomUUID()));

/**
 * Turns the object's database back into one no migration has touched, the
 * way a vault created before any schema looks. Its constructor has already
 * migrated it by the time a test gets to run code inside it.
 */
const wipe = (storage: DurableObjectStorage): void => {
  const tables = () =>
    storage.sql
      .exec<{ name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'",
      )
      .toArray();
  // Virtual tables first: dropping one drops its shadow tables with it.
  for (const { name, sql } of tables()) {
    if (sql.startsWith("CREATE VIRTUAL TABLE")) storage.sql.exec(`DROP TABLE "${name}"`);
  }
  for (const { name } of tables()) storage.sql.exec(`DROP TABLE "${name}"`);
};

const createNotes: Migration = (sql) => {
  sql.exec("CREATE TABLE notes (path TEXT PRIMARY KEY)");
};
const addTitles: Migration = (sql) => {
  sql.exec("ALTER TABLE notes ADD COLUMN title TEXT NOT NULL DEFAULT ''");
};

describe("migrate", () => {
  test("runs only the migrations an older schema has not had, and keeps its data", async () => {
    await runInDurableObject(newVault(), (_vault, state) => {
      wipe(state.storage);
      migrate(state.storage, [createNotes]);
      state.storage.sql.exec("INSERT INTO notes (path) VALUES ('a.md')");

      // createNotes would fail if it ran again: the table exists.
      migrate(state.storage, [createNotes, addTitles]);

      expect(schemaVersion(state.storage)).toBe(2);
      expect(state.storage.sql.exec("SELECT path, title FROM notes").toArray()).toEqual([
        { path: "a.md", title: "" },
      ]);
    });
  });

  test("a migration that fails leaves the schema as it was", async () => {
    await runInDurableObject(newVault(), (_vault, state) => {
      wipe(state.storage);
      migrate(state.storage, [createNotes]);
      const halfDone: Migration = (sql) => {
        sql.exec("ALTER TABLE notes ADD COLUMN title TEXT");
        sql.exec("ALTER TABLE no_such_table ADD COLUMN x TEXT");
      };

      expect(() => migrate(state.storage, [createNotes, halfDone])).toThrow(/no such table/);

      expect(schemaVersion(state.storage)).toBe(1);
      const columns = state.storage.sql
        .exec<{ name: string }>("SELECT name FROM pragma_table_info('notes')")
        .toArray();
      expect(columns).toEqual([{ name: "path" }]);
    });
  });

  test("a schema newer than the code is a defect, not something to undo", async () => {
    await runInDurableObject(newVault(), (_vault, state) => {
      wipe(state.storage);
      migrate(state.storage, [createNotes, addTitles]);

      expect(() => migrate(state.storage, [createNotes])).toThrow(/newer/);
    });
  });
});

describe("VaultObject", () => {
  test("starts on the latest schema", async () => {
    const version = await runInDurableObject(newVault(), (_vault, state) =>
      schemaVersion(state.storage),
    );

    expect(version).toBe(VAULT_MIGRATIONS.length);
  });

  test("a vault on an older schema is upgraded when it starts", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      expect(schemaVersion(state.storage)).toBe(0);
    });

    await evictDurableObject(vault);

    const version = await runInDurableObject(vault, (_vault, state) =>
      schemaVersion(state.storage),
    );
    expect(version).toBe(VAULT_MIGRATIONS.length);
  });

  test("notes a vault held before search existed are found once it is upgraded", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      // The schema just before the search index: files with their text.
      migrate(state.storage, VAULT_MIGRATIONS.slice(0, 2));
      state.storage.sql.exec(
        "INSERT INTO files (path, kind, version, hash, text) VALUES ('舊.md', 'file', 'v1', 'h', '以前寫的筆記')",
      );
    });

    await evictDurableObject(vault);

    expect((await vault.search("以前寫")).map((hit) => hit.path)).toEqual(["舊.md"]);
    expect((await vault.search("筆記")).map((hit) => hit.path)).toEqual(["舊.md"]);
  });
});

describe("the link index", () => {
  test("holds the links of the notes a vault had before it, so renaming one of their targets rewrites them", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      // The two steps before the link index, and notes stored as they stored them.
      migrate(state.storage, VAULT_MIGRATIONS.slice(0, 2));
      const insert =
        "INSERT INTO files (path, kind, version, hash, text) VALUES (?, 'file', ?, '', ?)";
      state.storage.sql.exec(insert, "想法.md", "1", "");
      state.storage.sql.exec(insert, "a.md", "2", "見 [[想法]]");
    });
    await evictDurableObject(vault);

    const text = await runInDurableObject(vault, async (object) => {
      const moved = object.move(notePath("想法.md"), notePath("靈感.md"), { links: "rewrite" });
      expect(moved._tag).toBe("Ok");
      const read = object.read(notePath("a.md"));
      return read._tag === "Ok" ? read.value.text : undefined;
    });

    expect(text).toBe("見 [[靈感]]");
  });
});

describe("history", () => {
  test("a file a vault held before history existed starts with one version, its content", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      // The steps before history, and a note stored as they stored it.
      migrate(state.storage, VAULT_MIGRATIONS.slice(0, 4));
      state.storage.sql.exec(
        "INSERT INTO files (path, kind, version, hash, text) VALUES ('舊.md', 'file', 'v1', 'h', '以前寫的')",
      );
    });
    await evictDurableObject(vault);

    const text = await runInDurableObject(vault, async (object) => {
      const history = object.history(notePath("舊.md"));
      const [only] = history._tag === "Ok" ? history.value : [];
      expect(history._tag === "Ok" ? history.value : []).toHaveLength(1);
      const read = object.readVersion(notePath("舊.md"), only?.id ?? "");
      return read._tag === "Ok" ? read.value.text : undefined;
    });

    expect(text).toBe("以前寫的");
  });
});

describe("the key for path tokens (路徑代號)", () => {
  /** The schema just before it, as it is on every vault deployed so far. */
  const BEFORE = VAULT_MIGRATIONS.slice(0, 9);

  test("a vault from before it gets one that stays, and keeps everything it held", async () => {
    const vault = newVault();
    const path = notePath("旅行/京都.md");
    await vault.create(path, new TextEncoder().encode("第一天，見 [[行李]]"), "device");
    const packed = notePath("行李.md");
    await vault.create(packed, new TextEncoder().encode("雨傘"), "device");
    const stored = await vault.read(packed);
    await vault.deleteFile(packed, stored._tag === "Ok" ? stored.value.version : "", "device");
    const everything = () =>
      runInDurableObject(vault, (_vault, { storage: { sql } }) =>
        ["files", "changes", "links", "history", "trash", "appends", "reports", "note_search"].map(
          (table) => sql.exec(`SELECT * FROM ${table}`).toArray(),
        ),
      );
    await runInDurableObject(vault, (_vault, { storage }) => {
      // Undo the step: back to the schema the vault had before.
      storage.sql.exec("DROP TABLE path_key");
      storage.sql.exec("UPDATE schema_version SET version = ?", BEFORE.length);
    });
    const before = await everything();
    expect(before.flat().length).toBeGreaterThan(5);

    await evictDurableObject(vault);

    const key = await vault.pathKey();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await everything()).toEqual(before);
    expect(await runInDurableObject(vault, (_vault, { storage }) => schemaVersion(storage))).toBe(
      VAULT_MIGRATIONS.length,
    );

    // Starting again neither runs the step again nor makes another key.
    await evictDurableObject(vault);
    expect(await vault.pathKey()).toBe(key);
  });

  test("a database built by the steps before it takes the step", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      migrate(state.storage, BEFORE);
      expect(schemaVersion(state.storage)).toBe(9);
    });

    await evictDurableObject(vault);

    expect(await vault.pathKey()).toMatch(/^[0-9a-f]{64}$/);
  });

  test("every vault has a key of its own", async () => {
    expect(await newVault().pathKey()).not.toBe(await newVault().pathKey());
  });
});

describe("modification times (修改時間)", () => {
  test("a file a vault held before them was modified when its current version was saved", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      // The steps before modification times, and files stored as they stored them.
      migrate(state.storage, VAULT_MIGRATIONS.slice(0, 8));
      const { sql } = state.storage;
      const file = "INSERT INTO files (path, kind, version, hash, text) VALUES (?, ?, ?, ?, ?)";
      sql.exec(file, "日記", "directory", "", null, null);
      sql.exec(file, "日記/a.md", "file", "v1", "h1", "以前寫的");
      sql.exec(file, "b.png", "file", "v2", "h2", null);
      const saved =
        "INSERT INTO history (path, started_at, saved_at, device, hash, text) VALUES (?, ?, ?, '', ?, ?)";
      sql.exec(saved, "日記/a.md", 1000, 2000, "h0", "更早的");
      sql.exec(saved, "日記/a.md", 3000, 4000, "h1", "以前寫的");
      sql.exec(saved, "b.png", 5000, 5000, "h2", null);
      // Moved to where a file since deleted was, whose versions started later.
      sql.exec(file, "c.md", "file", "v3", "h3", "搬來的");
      sql.exec(saved, "c.md", 6000, 6000, "h3", "搬來的");
      sql.exec(saved, "c.md", 7000, 7000, "h4", "刪掉的");
    });

    await evictDurableObject(vault);

    expect((await vault.list()).entries).toEqual([
      { kind: "file", path: "b.png", version: "v2", hash: "h2", modifiedAt: 5000 },
      { kind: "file", path: "c.md", version: "v3", hash: "h3", modifiedAt: 6000 },
      { kind: "folder", path: "日記" },
      { kind: "file", path: "日記/a.md", version: "v1", hash: "h1", modifiedAt: 4000 },
    ]);
    // Search still finds the notes, and follows them as they move.
    await vault.move(notePath("日記/a.md"), notePath("d.md"), { links: "keep" });
    expect((await vault.search("以前寫")).map((hit) => hit.path)).toEqual(["d.md"]);
  });
});

describe("the indexes of notes only", () => {
  test("a file a vault held that is a note no longer, with its text here, leaves both indexes", async () => {
    const vault = newVault();
    await runInDurableObject(vault, (_vault, state) => {
      wipe(state.storage);
      // The steps before, a note, and one renamed to something else, still indexed.
      migrate(state.storage, VAULT_MIGRATIONS.slice(0, 10));
      const { sql } = state.storage;
      for (const path of ["a.md", "b.txt"]) {
        sql.exec(
          "INSERT INTO files (path, kind, version, hash, text) VALUES (?, 'file', ?, 'h', '帶雨傘 [[行李]]')",
          path,
          path,
        );
        sql.exec("INSERT INTO links (source, name) VALUES (?, '行李')", path);
      }
    });

    await evictDurableObject(vault);

    expect((await vault.search("帶雨傘")).map((hit) => hit.path)).toEqual(["a.md"]);
    const indexed = await runInDurableObject(vault, (_vault, { storage: { sql } }) => [
      sql.exec("SELECT path FROM note_search").toArray(),
      sql.exec("SELECT source FROM links").toArray(),
    ]);
    expect(indexed).toEqual([[{ path: "a.md" }], [{ source: "a.md" }]]);
  });
});
