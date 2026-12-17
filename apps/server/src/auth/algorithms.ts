// Which passkey algorithms Kushi accepts, in which order, and which keys may
// claim them (ADR 0012).
import { cose, decodeCredentialPublicKey } from "@simplewebauthn/server/helpers";

/**
 * The COSE algorithms Kushi asks for, strongest first: the authenticator
 * picks the first one it supports. ML-DSA-65, ML-DSA-44, ES512, ES384,
 * RS256, ES256, EdDSA. Anything else (RS1, ES256K, …) is refused.
 */
export const SUPPORTED_ALGORITHMS = [-49, -48, -36, -35, -257, -7, -8] as const;

export type PasskeyAlgorithm = (typeof SUPPORTED_ALGORITHMS)[number];

const isSupported = (alg: number): alg is PasskeyAlgorithm =>
  SUPPORTED_ALGORITHMS.some((supported) => supported === alg);

/** The algorithms on 256-bit curves, which the account page marks as weaker. */
export const isWeak = (alg: PasskeyAlgorithm): boolean => alg === -7 || alg === -8;

/** The algorithm's usual name, for the account page. */
export const ALGORITHM_NAMES: Record<PasskeyAlgorithm, string> = {
  [-49]: "ML-DSA-65",
  [-48]: "ML-DSA-44",
  [-36]: "ES512",
  [-35]: "ES384",
  [-257]: "RS256",
  [-7]: "ES256",
  [-8]: "EdDSA",
};

const { COSEKEYS, COSEKTY, COSECRV } = cose;

/** The key type, and for curves the curve, each algorithm needs. */
const KEY_SHAPES: Record<PasskeyAlgorithm, { kty: cose.COSEKTY; crv?: cose.COSECRV }> = {
  [-49]: { kty: COSEKTY.AKP },
  [-48]: { kty: COSEKTY.AKP },
  [-36]: { kty: COSEKTY.EC2, crv: COSECRV.P521 },
  [-35]: { kty: COSEKTY.EC2, crv: COSECRV.P384 },
  [-257]: { kty: COSEKTY.RSA },
  [-7]: { kty: COSEKTY.EC2, crv: COSECRV.P256 },
  [-8]: { kty: COSEKTY.OKP, crv: COSECRV.ED25519 },
};

/**
 * The algorithm of a COSE public key, if Kushi accepts it and the key is the
 * kind that algorithm signs with. SimpleWebAuthn picks the curve from `crv`
 * and the hash from `alg` independently, so a key that says ES256 but sits
 * on P-384 would otherwise pass.
 */
export const acceptedAlgorithm = (
  publicKey: Uint8Array<ArrayBuffer>,
): PasskeyAlgorithm | undefined => {
  const key = decodeCredentialPublicKey(publicKey);
  const alg = key.get(COSEKEYS.alg);
  if (typeof alg !== "number" || !isSupported(alg)) return undefined;
  const shape = KEY_SHAPES[alg];
  if (key.get(COSEKEYS.kty) !== shape.kty) return undefined;
  const crv =
    cose.isCOSEPublicKeyEC2(key) || cose.isCOSEPublicKeyOKP(key)
      ? key.get(COSEKEYS.crv)
      : undefined;
  return crv === shape.crv ? alg : undefined;
};
