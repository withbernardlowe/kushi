// The server's accounts, their passkeys, and their sign-in sessions, in one
// SQLite-backed Durable Object (ADR 0012). Everything that must not happen
// twice (a registration code, a challenge) is checked and used up here, in
// one place, without a gap between the check and the write.
import { DurableObject } from "cloudflare:workers";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import { migrate } from "../vault/migrations.ts";
import {
  acceptedAlgorithm,
  ALGORITHM_NAMES,
  isWeak,
  SUPPORTED_ALGORITHMS,
  type PasskeyAlgorithm,
} from "./algorithms.ts";
import { ACCOUNT_MIGRATIONS } from "./account-migrations.ts";
import { sha256Hex } from "../sha256.ts";
import { type Ability, type Reach, reachedVaults } from "../access/access.ts";
import {
  type KeyForm,
  type KeyView,
  newKey,
  parseStoredAbilities,
  parseStoredReach,
  storedAbilities,
  storedReach,
} from "../access/integration-keys.ts";

/** Where the passkeys are bound: the server's hostname, and its origin. */
export type RelyingParty = { readonly id: string; readonly origin: string };

export type Role = "owner" | "member";

/** A signed-in account, as a session resolves to it. */
export type Account = { readonly id: string; readonly name: string; readonly role: Role };

/** A passkey as the account page shows it. */
export type PasskeySummary = {
  readonly id: string;
  readonly algorithm: PasskeyAlgorithm;
  readonly algorithmName: string;
  /** On a 256-bit curve (ES256, EdDSA): worth replacing with a stronger one. */
  readonly weak: boolean;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
};

/** An OAuth grant, as the provider names it: its ID and its account's. */
export type GrantRef = { readonly id: string; readonly accountId: string };

export type AccountView = Account & { readonly passkeys: readonly PasskeySummary[] };

/** What a registration code is for. */
export type CodePurpose = "setup" | "recovery";

// Outcomes cross the RPC boundary as plain tagged objects: class instances
// (Ok, Err, error classes) do not survive it.
export type InvalidCode = { readonly _tag: "InvalidCode" };
export type VerificationFailed = { readonly _tag: "VerificationFailed"; readonly reason: string };
export type UnknownPasskey = { readonly _tag: "UnknownPasskey" };
export type SignedIn = { readonly _tag: "SignedIn"; readonly session: string };

/**
 * WebAuthn options, as the JSON text the page hands to
 * `PublicKeyCredential.parse…OptionsFromJSON()`. Text, because the
 * library's option types do not cross the RPC boundary.
 */
export type OptionsJSON = string;

export type RegistrationOptions =
  | { readonly _tag: "Options"; readonly purpose: CodePurpose; readonly options: OptionsJSON }
  | InvalidCode;
export type Registered = SignedIn | InvalidCode | VerificationFailed;
export type PasskeyAdded = { readonly _tag: "PasskeyAdded" } | VerificationFailed;
export type SignIn = SignedIn | UnknownPasskey | VerificationFailed;
export type Renamed =
  | { readonly _tag: "Renamed" }
  | { readonly _tag: "NameTaken" }
  | { readonly _tag: "InvalidName" };
export type Revoked =
  | { readonly _tag: "Revoked" }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "LastPasskey" };

export type VaultCreated =
  | { readonly _tag: "Created"; readonly vault: VaultSummary }
  | { readonly _tag: "NameTaken" }
  | { readonly _tag: "InvalidName" };

export type KeyCreated =
  | { readonly _tag: "Created"; readonly key: string; readonly view: KeyView }
  | { readonly _tag: "InvalidName" }
  /** The form names a vault the account does not own. */
  | { readonly _tag: "UnknownVault" }
  /** The day picked has already ended. */
  | { readonly _tag: "AlreadyExpired" };
export type KeyRevoked = { readonly _tag: "Revoked" } | { readonly _tag: "NotFound" };
export type KeyRenamed =
  | { readonly _tag: "Renamed"; readonly view: KeyView }
  | { readonly _tag: "InvalidName" }
  | { readonly _tag: "NotFound" };

/** A key that works: whose it is, where it reaches, what it may do. */
export type ActiveKey = {
  readonly id: string;
  readonly accountId: string;
  readonly reach: Reach;
  readonly abilities: readonly Ability[];
};

type KeyRow = {
  id: string;
  account_id: string;
  name: string;
  reach: string;
  abilities: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
};

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_NAME = "owner";
/** The longest name of an account, a vault or an integration key. */
export const MAX_NAME_LENGTH = 64;

/** A name as kept, trimmed; undefined when it is empty or too long. */
const validName = (name: string): string | undefined => {
  const trimmed = name.trim();
  return trimmed === "" || trimmed.length > MAX_NAME_LENGTH ? undefined : trimmed;
};

/** What a challenge was handed out for, and what finishing it needs. */
type Challenge = {
  readonly purpose: "setup" | "recovery" | "add" | "login";
  readonly account_id: string | null;
  readonly code_hash: string | null;
};

type PasskeyRow = {
  id: string;
  account_id: string;
  public_key: ArrayBuffer;
  alg: PasskeyAlgorithm;
  counter: number;
  transports: string;
  created_at: number;
  last_used_at: number | null;
};

const randomToken = (): string =>
  isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));

const parseTransports = (text: string): string[] => {
  const parsed: unknown = JSON.parse(text);
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
};

const reachOf = (row: KeyRow): Reach =>
  parseStoredReach(row.reach) ?? panic(`Key ${row.id} has a broken reach: ${row.reach}`);

const keyView = (row: KeyRow): KeyView => ({
  id: row.id,
  name: row.name,
  reach: reachOf(row),
  abilities: parseStoredAbilities(row.abilities),
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  expiresAt: row.expires_at,
});

const failed = (cause: unknown): VerificationFailed => ({
  _tag: "VerificationFailed",
  reason: cause instanceof Error ? cause.message : String(cause),
});

export class AccountObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage, ACCOUNT_MIGRATIONS));
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  // Registration codes ---------------------------------------------------

  /**
   * What `code` is for, if it is one of the server's codes, has not been
   * used, and fits the server's state: setting up needs a server without an
   * owner, recovery one with an owner.
   */
  private async codePurpose(
    code: string,
  ): Promise<{ purpose: CodePurpose; hash: string } | undefined> {
    if (code === "") return undefined;
    const hash = await sha256Hex(code);
    const purpose = await this.purposeOfHash(hash);
    return purpose === undefined || !this.codeUsable(purpose, hash) ? undefined : { purpose, hash };
  }

  private async purposeOfHash(hash: string): Promise<CodePurpose | undefined> {
    const { SETUP_CODE, RECOVERY_CODE } = this.env;
    if (SETUP_CODE !== undefined && SETUP_CODE !== "" && hash === (await sha256Hex(SETUP_CODE))) {
      return "setup";
    }
    if (
      RECOVERY_CODE !== undefined &&
      RECOVERY_CODE !== "" &&
      hash === (await sha256Hex(RECOVERY_CODE))
    ) {
      return "recovery";
    }
    return undefined;
  }

  /** Synchronous, so it can be checked again right before the code is used up. */
  private codeUsable(purpose: CodePurpose, hash: string): boolean {
    const used =
      this.sql.exec("SELECT 1 FROM used_codes WHERE hash = ?", hash).toArray().length > 0;
    if (used) return false;
    const hasOwner = this.owner() !== undefined;
    return purpose === "setup" ? !hasOwner : hasOwner;
  }

  private owner(): Account | undefined {
    return this.sql
      .exec<Account>("SELECT id, name, role FROM accounts WHERE role = 'owner' LIMIT 1")
      .toArray()[0];
  }

  // Challenges -----------------------------------------------------------

  private storeChallenge(challenge: string, row: Challenge): void {
    const now = Date.now();
    this.sql.exec("DELETE FROM challenges WHERE expires_at < ?", now);
    this.sql.exec(
      "INSERT INTO challenges (challenge, purpose, account_id, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)",
      challenge,
      row.purpose,
      row.account_id,
      row.code_hash,
      now + CHALLENGE_TTL_MS,
    );
  }

  /** Uses up a challenge: it answers once, whatever happens next. */
  private takeChallenge(challenge: string): Challenge | undefined {
    const row = this.sql
      .exec<Challenge & { expires_at: number }>(
        "SELECT purpose, account_id, code_hash, expires_at FROM challenges WHERE challenge = ?",
        challenge,
      )
      .toArray()[0];
    this.sql.exec("DELETE FROM challenges WHERE challenge = ?", challenge);
    return row === undefined || row.expires_at < Date.now() ? undefined : row;
  }

  // Registering passkeys -------------------------------------------------

  private async creationOptions(
    rp: RelyingParty,
    account: { id: string; name: string },
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const existing = this.sql
      .exec<{ id: string; transports: string }>(
        "SELECT id, transports FROM passkeys WHERE account_id = ?",
        account.id,
      )
      .toArray();
    return generateRegistrationOptions({
      rpName: "Kushi",
      rpID: rp.id,
      userName: account.name,
      userID: new TextEncoder().encode(account.id),
      attestationType: "none",
      excludeCredentials: existing.map((row) => ({
        id: row.id,
        transports: parseTransports(row.transports),
      })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      supportedAlgorithmIDs: [...SUPPORTED_ALGORITHMS],
    });
  }

  /** Registration options for a registration code, or nothing if the code does not work. */
  async registrationOptions(code: string, rp: RelyingParty): Promise<RegistrationOptions> {
    const usable = await this.codePurpose(code);
    if (usable === undefined) return { _tag: "InvalidCode" };
    const account =
      usable.purpose === "setup" ? { id: crypto.randomUUID(), name: DEFAULT_NAME } : this.owner();
    if (account === undefined) return { _tag: "InvalidCode" };
    const options = await this.creationOptions(rp, account);
    this.storeChallenge(options.challenge, {
      purpose: usable.purpose,
      account_id: account.id,
      code_hash: usable.hash,
    });
    return { _tag: "Options", purpose: usable.purpose, options: JSON.stringify(options) };
  }

  /**
   * Verifies a new passkey against the challenge it answers. Returns the
   * challenge it used up and what to store, or why it was refused.
   */
  private async verifyNewPasskey(
    response: RegistrationResponseJSON,
    rp: RelyingParty,
    accepts: (challenge: Challenge) => boolean,
  ): Promise<
    | { _tag: "Verified"; challenge: Challenge; row: Omit<PasskeyRow, "account_id"> }
    | VerificationFailed
  > {
    let taken: Challenge | undefined;
    const verified = await fromPromise(
      () =>
        verifyRegistrationResponse({
          response,
          expectedChallenge: (challenge) => {
            taken = this.takeChallenge(challenge);
            return taken !== undefined && accepts(taken);
          },
          expectedOrigin: rp.origin,
          expectedRPID: rp.id,
          requireUserVerification: true,
          supportedAlgorithmIDs: [...SUPPORTED_ALGORITHMS],
        }),
      failed,
    );
    if (verified._tag === "Err") return verified.error;
    const { registrationInfo } = verified.value;
    if (!verified.value.verified || registrationInfo === undefined || taken === undefined) {
      return { _tag: "VerificationFailed", reason: "The passkey did not verify." };
    }
    const { credential } = registrationInfo;
    const alg = acceptedAlgorithm(credential.publicKey);
    if (alg === undefined) {
      return {
        _tag: "VerificationFailed",
        reason: "The passkey's key does not match the algorithm it claims.",
      };
    }
    return {
      _tag: "Verified",
      challenge: taken,
      row: {
        id: credential.id,
        public_key: credential.publicKey.slice().buffer,
        alg,
        counter: credential.counter,
        transports: JSON.stringify(credential.transports ?? []),
        created_at: Date.now(),
        last_used_at: null,
      },
    };
  }

  private insertPasskey(accountId: string, row: Omit<PasskeyRow, "account_id">): void {
    this.sql.exec(
      "INSERT INTO passkeys (id, account_id, public_key, alg, counter, transports, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      row.id,
      accountId,
      row.public_key,
      row.alg,
      row.counter,
      row.transports,
      row.created_at,
      row.last_used_at,
    );
  }

  /**
   * Finishes a registration a code started: sets up the owner, or adds a
   * passkey to the owner's account. Uses up the code, and signs in.
   */
  async register(
    code: string,
    response: RegistrationResponseJSON,
    rp: RelyingParty,
  ): Promise<Registered> {
    const hash = await sha256Hex(code);
    const result = await this.verifyNewPasskey(
      response,
      rp,
      (challenge) =>
        (challenge.purpose === "setup" || challenge.purpose === "recovery") &&
        challenge.code_hash === hash,
    );
    if (result._tag === "VerificationFailed") return result;
    const { challenge, row } = result;
    const purpose = challenge.purpose === "setup" ? "setup" : "recovery";
    const accountId = challenge.account_id;
    if (accountId === null) return { _tag: "InvalidCode" };
    const session = randomToken();
    const sessionHash = await sha256Hex(session);
    // Checked again right before it is used up, with nothing in between:
    // another tab may have used the code while this passkey was verified.
    if (!this.codeUsable(purpose, hash)) return { _tag: "InvalidCode" };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO used_codes (hash, used_at) VALUES (?, ?)", hash, Date.now());
      if (purpose === "setup") {
        this.sql.exec(
          "INSERT INTO accounts (id, name, role, created_at) VALUES (?, ?, 'owner', ?)",
          accountId,
          DEFAULT_NAME,
          Date.now(),
        );
      }
      this.insertPasskey(accountId, row);
      this.insertSession(sessionHash, accountId);
    });
    return { _tag: "SignedIn", session };
  }

  /** Options for a signed-in account to register one more passkey. */
  async passkeyOptions(accountId: string, rp: RelyingParty): Promise<OptionsJSON> {
    const account = this.accountRow(accountId);
    const options = await this.creationOptions(rp, account);
    this.storeChallenge(options.challenge, {
      purpose: "add",
      account_id: accountId,
      code_hash: null,
    });
    return JSON.stringify(options);
  }

  async addPasskey(
    accountId: string,
    response: RegistrationResponseJSON,
    rp: RelyingParty,
  ): Promise<PasskeyAdded> {
    const result = await this.verifyNewPasskey(
      response,
      rp,
      (challenge) => challenge.purpose === "add" && challenge.account_id === accountId,
    );
    if (result._tag === "VerificationFailed") return result;
    this.insertPasskey(accountId, result.row);
    return { _tag: "PasskeyAdded" };
  }

  // Signing in -----------------------------------------------------------

  /** Options for signing in with any passkey: no account name to type. */
  async loginOptions(rp: RelyingParty): Promise<OptionsJSON> {
    const options = await generateAuthenticationOptions({
      rpID: rp.id,
      userVerification: "required",
    });
    this.storeChallenge(options.challenge, { purpose: "login", account_id: null, code_hash: null });
    return JSON.stringify(options);
  }

  async login(response: AuthenticationResponseJSON, rp: RelyingParty): Promise<SignIn> {
    const passkey = this.sql
      .exec<PasskeyRow>("SELECT * FROM passkeys WHERE id = ?", response.id)
      .toArray()[0];
    if (passkey === undefined) return { _tag: "UnknownPasskey" };
    // A discoverable passkey says whose it is; it must be the account that
    // registered it.
    const userHandle = response.response.userHandle;
    const owner =
      userHandle === undefined
        ? undefined
        : new TextDecoder().decode(isoBase64URL.toBuffer(userHandle));
    if (owner !== passkey.account_id) {
      return { _tag: "VerificationFailed", reason: "The passkey belongs to another account." };
    }
    const verified = await fromPromise(
      () =>
        verifyAuthenticationResponse({
          response,
          expectedChallenge: (challenge) => this.takeChallenge(challenge)?.purpose === "login",
          expectedOrigin: rp.origin,
          expectedRPID: rp.id,
          requireUserVerification: true,
          credential: {
            id: passkey.id,
            publicKey: new Uint8Array(passkey.public_key),
            counter: passkey.counter,
            transports: parseTransports(passkey.transports),
          },
        }),
      failed,
    );
    if (verified._tag === "Err") return verified.error;
    if (!verified.value.verified) {
      return { _tag: "VerificationFailed", reason: "The passkey did not verify." };
    }
    const session = randomToken();
    const sessionHash = await sha256Hex(session);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?",
        verified.value.authenticationInfo.newCounter,
        Date.now(),
        passkey.id,
      );
      this.insertSession(sessionHash, passkey.account_id);
    });
    return { _tag: "SignedIn", session };
  }

  // Sessions -------------------------------------------------------------

  private insertSession(tokenHash: string, accountId: string): void {
    const now = Date.now();
    this.sql.exec("DELETE FROM sessions WHERE expires_at < ?", now);
    this.sql.exec(
      "INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)",
      tokenHash,
      accountId,
      now + SESSION_TTL_MS,
    );
  }

  /** The account a session token signs in, if the session is still on. */
  async sessionAccount(token: string): Promise<Account | undefined> {
    const tokenHash = await sha256Hex(token);
    return this.sql
      .exec<Account>(
        "SELECT a.id, a.name, a.role FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at >= ?",
        tokenHash,
        Date.now(),
      )
      .toArray()[0];
  }

  async endSession(token: string): Promise<void> {
    this.sql.exec("DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token));
  }

  // The account ----------------------------------------------------------

  private accountRow(accountId: string): Account {
    return this.sql
      .exec<Account>("SELECT id, name, role FROM accounts WHERE id = ?", accountId)
      .one();
  }

  account(accountId: string): AccountView {
    const passkeys = this.sql
      .exec<PasskeyRow>(
        "SELECT * FROM passkeys WHERE account_id = ? ORDER BY created_at",
        accountId,
      )
      .toArray()
      .map((row): PasskeySummary => ({
        id: row.id,
        algorithm: row.alg,
        algorithmName: ALGORITHM_NAMES[row.alg],
        weak: isWeak(row.alg),
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      }));
    return { ...this.accountRow(accountId), passkeys };
  }

  /** Renames the account. Names are unique on the server. */
  rename(accountId: string, name: string): Renamed {
    const trimmed = validName(name);
    if (trimmed === undefined) return { _tag: "InvalidName" };
    const taken = this.sql
      .exec("SELECT 1 FROM accounts WHERE name = ? AND id != ?", trimmed, accountId)
      .toArray();
    if (taken.length > 0) return { _tag: "NameTaken" };
    this.sql.exec("UPDATE accounts SET name = ? WHERE id = ?", trimmed, accountId);
    return { _tag: "Renamed" };
  }

  /** Revokes one of the account's passkeys, but never the last one. */
  revokePasskey(accountId: string, passkeyId: string): Revoked {
    const passkeys = this.sql
      .exec<{ id: string }>("SELECT id FROM passkeys WHERE account_id = ?", accountId)
      .toArray();
    if (!passkeys.some((passkey) => passkey.id === passkeyId)) return { _tag: "NotFound" };
    if (passkeys.length === 1) return { _tag: "LastPasskey" };
    this.sql.exec("DELETE FROM passkeys WHERE id = ?", passkeyId);
    return { _tag: "Revoked" };
  }

  // Vaults ---------------------------------------------------------------

  /** Creates a vault the account owns. Names are unique within the account. */
  createVault(accountId: string, name: string): VaultCreated {
    const trimmed = validName(name);
    if (trimmed === undefined) return { _tag: "InvalidName" };
    const taken = this.sql
      .exec("SELECT 1 FROM vaults WHERE account_id = ? AND name = ?", accountId, trimmed)
      .toArray();
    if (taken.length > 0) return { _tag: "NameTaken" };
    const vault = { id: crypto.randomUUID(), name: trimmed };
    this.sql.exec(
      "INSERT INTO vaults (id, account_id, name, created_at) VALUES (?, ?, ?, ?)",
      vault.id,
      accountId,
      vault.name,
      Date.now(),
    );
    return { _tag: "Created", vault };
  }

  /** The account's vaults, oldest first. */
  vaults(accountId: string): VaultSummary[] {
    return this.sql
      .exec<VaultSummary>(
        "SELECT id, name FROM vaults WHERE account_id = ? ORDER BY created_at, name",
        accountId,
      )
      .toArray();
  }

  // OAuth grants ---------------------------------------------------------
  // The OAuth provider keeps the grants; this keeps what it does not: when
  // each was last used, and the refresh tokens it has retired.

  /**
   * Records that the token endpoint issued the refresh token `issuedHash` for
   * the grant, in exchange for `presentedHash` (null for an authorization
   * code). Once a refresh token's successor is used, the provider no longer
   * takes it, and neither does the client that holds the successor: it is
   * retired, and presenting it again means a copy is in other hands.
   */
  refreshTokenIssued(grant: GrantRef, presentedHash: string | null, issuedHash: string): void {
    const known = this.sql
      .exec<{ current_refresh_hash: string; previous_refresh_hash: string | null }>(
        "SELECT current_refresh_hash, previous_refresh_hash FROM grants WHERE id = ?",
        grant.id,
      )
      .toArray()[0];
    if (
      known !== undefined &&
      known.previous_refresh_hash !== null &&
      presentedHash === known.current_refresh_hash
    ) {
      this.sql.exec(
        "INSERT OR IGNORE INTO retired_refresh_tokens (hash, grant_id, account_id) VALUES (?, ?, ?)",
        known.previous_refresh_hash,
        grant.id,
        grant.accountId,
      );
    }
    this.sql.exec(
      `INSERT INTO grants (id, account_id, current_refresh_hash, previous_refresh_hash, last_used_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         current_refresh_hash = excluded.current_refresh_hash,
         previous_refresh_hash = excluded.previous_refresh_hash,
         last_used_at = excluded.last_used_at`,
      grant.id,
      grant.accountId,
      issuedHash,
      presentedHash,
      Date.now(),
    );
  }

  /** The grant a retired refresh token belonged to, if `hash` is one. */
  retiredRefreshToken(hash: string): GrantRef | undefined {
    return this.sql
      .exec<GrantRef>(
        "SELECT grant_id AS id, account_id AS accountId FROM retired_refresh_tokens WHERE hash = ?",
        hash,
      )
      .toArray()[0];
  }

  /** Records that a client used the grant `grantId` just now. */
  grantUsed(grantId: string): void {
    this.sql.exec("UPDATE grants SET last_used_at = ? WHERE id = ?", Date.now(), grantId);
  }

  /** When each of the account's grants was last used, by grant ID. */
  grantsLastUsed(accountId: string): Record<string, number> {
    const rows = this.sql
      .exec<{ id: string; last_used_at: number }>(
        "SELECT id, last_used_at FROM grants WHERE account_id = ?",
        accountId,
      )
      .toArray();
    return Object.fromEntries(rows.map((row) => [row.id, row.last_used_at]));
  }

  /** Forgets a grant the OAuth provider revoked. */
  forgetGrant(grantId: string): void {
    this.sql.exec("DELETE FROM grants WHERE id = ?", grantId);
    this.sql.exec("DELETE FROM retired_refresh_tokens WHERE grant_id = ?", grantId);
  }

  // Integration keys -----------------------------------------------------
  // Keys the owner gives services that cannot sign in (ADR 0014). The key
  // itself is shown once, in what `createKey` returns; only its SHA-256 stays.

  /** Creates a key for the account, within the account's vaults. */
  async createKey(accountId: string, form: KeyForm): Promise<KeyCreated> {
    const name = validName(form.name);
    if (name === undefined) return { _tag: "InvalidName" };
    const owned = new Set(this.vaults(accountId).map((vault) => vault.id));
    const vaults = reachedVaults(form.reach);
    if (vaults !== "all" && !vaults.every((id) => owned.has(id))) return { _tag: "UnknownVault" };
    const now = Date.now();
    if (form.expiresAt !== null && form.expiresAt <= now) return { _tag: "AlreadyExpired" };
    const key = newKey();
    const row: KeyRow = {
      id: crypto.randomUUID(),
      account_id: accountId,
      name,
      reach: storedReach(form.reach),
      abilities: storedAbilities(form.abilities),
      created_at: now,
      last_used_at: null,
      expires_at: form.expiresAt,
    };
    this.sql.exec(
      "INSERT INTO integration_keys (id, account_id, name, key_hash, reach, abilities, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      row.id,
      accountId,
      row.name,
      await sha256Hex(key),
      row.reach,
      row.abilities,
      row.created_at,
      row.expires_at,
    );
    return { _tag: "Created", key, view: keyView(row) };
  }

  /** The account's keys not revoked, newest first; expired ones too, so the page can say so. */
  integrationKeys(accountId: string): KeyView[] {
    return this.sql
      .exec<KeyRow>(
        "SELECT * FROM integration_keys WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
        accountId,
      )
      .toArray()
      .map(keyView);
  }

  /** Renames one of the account's keys not revoked. The name is all that may change. */
  renameKey(accountId: string, keyId: string, newName: string): KeyRenamed {
    const name = validName(newName);
    if (name === undefined) return { _tag: "InvalidName" };
    const row = this.sql
      .exec<KeyRow>(
        "UPDATE integration_keys SET name = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL RETURNING *",
        name,
        keyId,
        accountId,
      )
      .toArray()[0];
    return row === undefined ? { _tag: "NotFound" } : { _tag: "Renamed", view: keyView(row) };
  }

  /** Revokes one of the account's keys: it stops working at once. */
  revokeKey(accountId: string, keyId: string): KeyRevoked {
    const revoked = this.sql.exec(
      "UPDATE integration_keys SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL",
      Date.now(),
      keyId,
      accountId,
    );
    return revoked.rowsWritten > 0 ? { _tag: "Revoked" } : { _tag: "NotFound" };
  }

  /** The key a bearer token is, if it is one that works. */
  async activeKey(key: string): Promise<ActiveKey | undefined> {
    const row = this.sql
      .exec<KeyRow>(
        "SELECT * FROM integration_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
        await sha256Hex(key),
        Date.now(),
      )
      .toArray()[0];
    if (row === undefined) return undefined;
    const { id, reach, abilities } = keyView(row);
    return { id, accountId: row.account_id, reach, abilities };
  }

  /**
   * The names of the account's keys among `ids`, revoked ones too: a vault's
   * history still names a key after it stops working.
   */
  keyNames(accountId: string, ids: readonly string[]): Record<string, string> {
    const rows = this.sql
      .exec<{ id: string; name: string }>(
        `SELECT id, name FROM integration_keys WHERE account_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
        accountId,
        ...ids,
      )
      .toArray();
    return Object.fromEntries(rows.map((row) => [row.id, row.name]));
  }

  /** Records that a service used the key `keyId` just now. */
  keyUsed(keyId: string): void {
    this.sql.exec("UPDATE integration_keys SET last_used_at = ? WHERE id = ?", Date.now(), keyId);
  }
}
