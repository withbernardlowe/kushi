// The SQL schema of the accounts' Durable Object. It migrates the way a
// vault does (see ../vault/migrations.ts): append only, run when the object
// starts.
import type { Migration } from "../vault/migrations.ts";

export const ACCOUNT_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    // Accounts: a random ID (no ':', which OAuth tokens use as a separator),
    // a name unique on the server, and a role.
    sql.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
        created_at INTEGER NOT NULL
      )
    `);
    // Passkeys, with the COSE algorithm each one signs with. ML-DSA public
    // keys run to a few kilobytes.
    sql.exec(`
      CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id),
        public_key BLOB NOT NULL,
        alg INTEGER NOT NULL,
        counter INTEGER NOT NULL,
        transports TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      )
    `);
    sql.exec("CREATE INDEX passkeys_by_account ON passkeys (account_id)");
    // WebAuthn challenges handed out and not yet answered; each answers once.
    sql.exec(`
      CREATE TABLE challenges (
        challenge TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        account_id TEXT,
        code_hash TEXT,
        expires_at INTEGER NOT NULL
      )
    `);
    // Registration codes already used, by SHA-256: a code works once.
    sql.exec("CREATE TABLE used_codes (hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL)");
    // Sign-in sessions of the server's own pages, by SHA-256 of the cookie.
    sql.exec(`
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id),
        expires_at INTEGER NOT NULL
      )
    `);
  },
  (sql) => {
    // The vaults each account owns. Their content is in a Durable Object of
    // their own (VaultObject), named by the vault's ID.
    sql.exec(`
      CREATE TABLE vaults (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id),
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (account_id, name)
      )
    `);
  },
  (sql) => {
    // What the OAuth provider does not keep about a grant: when its client
    // last used it, and its refresh token chain by SHA-256 (the token now
    // current, the one before it), to catch a refresh token used again.
    sql.exec(`
      CREATE TABLE grants (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id),
        current_refresh_hash TEXT NOT NULL,
        previous_refresh_hash TEXT,
        last_used_at INTEGER NOT NULL
      )
    `);
    sql.exec("CREATE INDEX grants_by_account ON grants (account_id)");
    // Refresh tokens whose successor has been used: presenting one again
    // means someone else holds a copy.
    sql.exec(`
      CREATE TABLE retired_refresh_tokens (
        hash TEXT PRIMARY KEY,
        grant_id TEXT NOT NULL,
        account_id TEXT NOT NULL
      )
    `);
  },
  (sql) => {
    // Integration keys (整合金鑰, ADR 0014): long-lived keys the owner gives a
    // service that cannot sign in. Only the key's SHA-256 is kept. A revoked
    // key stays, so a vault's history can still name it.
    sql.exec(`
      CREATE TABLE integration_keys (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id),
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        reach TEXT NOT NULL,
        abilities TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      )
    `);
    sql.exec("CREATE INDEX integration_keys_by_account ON integration_keys (account_id)");
  },
  (sql) => {
    // When a key stops working by itself: the end of the day the owner
    // picked, in milliseconds since the epoch. NULL: never.
    sql.exec("ALTER TABLE integration_keys ADD COLUMN expires_at INTEGER");
  },
];
