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
  const tables = storage.sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'",
    )
    .toArray();
  for (const { name } of tables) storage.sql.exec(`DROP TABLE "${name}"`);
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
      const read = await object.read(notePath("a.md"));
      return read._tag === "Ok" ? new TextDecoder().decode(read.value.content) : undefined;
    });

    expect(text).toBe("見 [[靈感]]");
  });
});
