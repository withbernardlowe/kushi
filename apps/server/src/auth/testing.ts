// A software passkey for the server's tests: it answers the server's
// WebAuthn options the way a browser and an authenticator would, signing with
// keys made by Web Crypto in the test. Nothing in the server knows about it.
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { panic } from "@kushi/core/lib/result/index.ts";

type CBOR = Parameters<typeof isoCBOR.encode>[0];

/** The COSE algorithms the software passkey can make a key for. */
export type KeyAlgorithm = -49 | -48 | -36 | -35 | -257 | -7 | -8;

/**
 * What the passkey claims about its key, when a test wants it to lie: a COSE
 * `alg` or curve that does not match the key it signs with.
 */
export type Claim = { readonly alg?: number; readonly crv?: number };

type KeySpec = {
  readonly generate: string | SubtleCryptoGenerateKeyAlgorithm;
  readonly sign: string | SubtleCryptoSignAlgorithm;
  /** WebAuthn wants ECDSA signatures in DER; Web Crypto gives r‖s. */
  readonly der: boolean;
};

const rsa: SubtleCryptoGenerateKeyAlgorithm = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
const ecdsa = (curve: string, hash: string): KeySpec => ({
  generate: { name: "ECDSA", namedCurve: curve },
  sign: { name: "ECDSA", hash },
  der: true,
});

const KEY_SPECS: Record<KeyAlgorithm, KeySpec> = {
  [-49]: { generate: "ML-DSA-65", sign: "ML-DSA-65", der: false },
  [-48]: { generate: "ML-DSA-44", sign: "ML-DSA-44", der: false },
  [-36]: ecdsa("P-521", "SHA-512"),
  [-35]: ecdsa("P-384", "SHA-384"),
  [-257]: { generate: rsa, sign: "RSASSA-PKCS1-v1_5", der: false },
  [-7]: ecdsa("P-256", "SHA-256"),
  [-8]: { generate: "Ed25519", sign: "Ed25519", der: false },
};

const COSE_CURVES: Record<string, number> = { "P-256": 1, "P-384": 2, "P-521": 3, Ed25519: 6 };

const bytes = (base64url: unknown): Uint8Array<ArrayBuffer> =>
  typeof base64url === "string"
    ? isoBase64URL.toBuffer(base64url)
    : panic("The key's JWK lacks a field the COSE key needs.");

const sha256 = async (data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", data));

const concat = (...parts: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const uint32 = (value: number): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
};

/** One unsigned big-endian integer as DER wants it: no leading zeros, a 0 before a high bit. */
const derInteger = (raw: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start += 1;
  const trimmed = raw.subarray(start);
  const value = (trimmed[0] ?? 0) >= 0x80 ? concat(new Uint8Array([0]), trimmed) : trimmed;
  return concat(new Uint8Array([0x02]), derLength(value.length), value);
};
const derLength = (length: number): Uint8Array<ArrayBuffer> =>
  length < 0x80 ? new Uint8Array([length]) : new Uint8Array([0x81, length]);

/** Web Crypto's ECDSA r‖s as the ASN.1 DER sequence WebAuthn carries. */
const toDer = (signature: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const half = signature.length / 2;
  const body = concat(
    derInteger(signature.subarray(0, half)),
    derInteger(signature.subarray(half)),
  );
  return concat(new Uint8Array([0x30]), derLength(body.length), body);
};

const coseKey = (jwk: JsonWebKey, alg: KeyAlgorithm, claim: Claim): Map<number, CBOR> => {
  const fields: Record<string, unknown> = { ...jwk };
  const claimedAlg = claim.alg ?? alg;
  switch (jwk.kty) {
    case "EC":
      return new Map<number, CBOR>([
        [1, 2],
        [3, claimedAlg],
        [-1, claim.crv ?? COSE_CURVES[jwk.crv ?? ""]],
        [-2, bytes(jwk.x)],
        [-3, bytes(jwk.y)],
      ]);
    case "OKP":
      return new Map<number, CBOR>([
        [1, 1],
        [3, claimedAlg],
        [-1, claim.crv ?? COSE_CURVES[jwk.crv ?? ""]],
        [-2, bytes(jwk.x)],
      ]);
    case "RSA":
      return new Map<number, CBOR>([
        [1, 3],
        [3, claimedAlg],
        [-1, bytes(jwk.n)],
        [-2, bytes(jwk.e)],
      ]);
    case "AKP":
      return new Map<number, CBOR>([
        [1, 7],
        [3, claimedAlg],
        [-1, bytes(fields["pub"])],
      ]);
    default:
      return panic(`No COSE key for a JWK of type ${jwk.kty}.`);
  }
};

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

const clientData = (type: string, challenge: string, origin: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

/** A passkey the test holds: one key pair, registered at most once. */
export type SoftwarePasskey = {
  /** Answers `navigator.credentials.create()` for these options. */
  readonly create: (
    options: PublicKeyCredentialCreationOptionsJSON,
    origin: string,
  ) => Promise<RegistrationResponseJSON>;
  /** Answers `navigator.credentials.get()`, as the passkey `create` made. */
  readonly get: (
    options: PublicKeyCredentialRequestOptionsJSON,
    origin: string,
  ) => Promise<AuthenticationResponseJSON>;
  /** The credential ID, once `create` has run. */
  readonly id: () => string;
};

/**
 * A passkey with a fresh key of `alg`. `claim` makes its COSE key say
 * something else about the key than the truth.
 */
export const softwarePasskey = async (
  alg: KeyAlgorithm,
  claim: Claim = {},
): Promise<SoftwarePasskey> => {
  const spec = KEY_SPECS[alg];
  const pair = await crypto.subtle.generateKey(spec.generate, true, ["sign", "verify"]);
  if (!("privateKey" in pair)) return panic(`${String(alg)} made a secret key, not a key pair.`);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  if (publicJwk instanceof ArrayBuffer) return panic("A JWK export returned bytes.");
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const id = isoBase64URL.fromBuffer(credentialId);
  let userHandle: string | undefined;
  let counter = 0;

  const sign = async (data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
    const signature = new Uint8Array(await crypto.subtle.sign(spec.sign, pair.privateKey, data));
    return spec.der ? toDer(signature) : signature;
  };

  return {
    id: () => id,
    create: async (options, origin) => {
      userHandle = options.user.id;
      const authData = concat(
        await sha256(new TextEncoder().encode(options.rp.id ?? new URL(origin).hostname)),
        new Uint8Array([FLAG_UP | FLAG_UV | FLAG_AT]),
        uint32(counter),
        new Uint8Array(16), // AAGUID: none
        new Uint8Array([0, credentialId.length]),
        credentialId,
        isoCBOR.encode(coseKey(publicJwk, alg, claim)),
      );
      const attestationObject = isoCBOR.encode(
        new Map<string, CBOR>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(
            clientData("webauthn.create", options.challenge, origin),
          ),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ["internal"],
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
    get: async (options, origin) => {
      counter += 1;
      const authData = concat(
        await sha256(new TextEncoder().encode(options.rpId ?? new URL(origin).hostname)),
        new Uint8Array([FLAG_UP | FLAG_UV]),
        uint32(counter),
      );
      const data = clientData("webauthn.get", options.challenge, origin);
      const signature = await sign(concat(authData, await sha256(data)));
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(data),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(signature),
          ...(userHandle === undefined ? {} : { userHandle }),
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
  };
};
