import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';

/**
 * OpenSSH key formats, written with Node's crypto only (no `ssh-keygen` needed):
 *   - public key line: `ssh-ed25519 <base64 blob> [comment]`, blob = string "ssh-ed25519" + string <32-byte key>;
 *   - private key: the unencrypted `openssh-key-v1` container (PROTOCOL.key in the OpenSSH sources), PEM-armoured
 *     with the "OPENSSH PRIVATE KEY" label, the same bytes `ssh-keygen -t ed25519 -N ''` writes;
 *   - fingerprint: `SHA256:` + unpadded base64 of SHA-256(blob), as `ssh-keygen -l` prints it.
 *
 * Why not `ssh-keygen`: it is missing on many Windows machines and in slim containers, it may prompt (passphrase,
 * overwrite) and its output differs between versions. Generating in-process gives one code path on every platform,
 * no subprocess and no prompt, and the file is written atomically with mode 0600 by the caller. The tests cross-check
 * the result with `ssh-keygen -y` where it exists.
 */

export const ED25519_KEY_TYPE = 'ssh-ed25519';

/** Built at run time so no literal armour line sits in the source (secret scanners look for it). */
const ARMOUR_LABEL = ['OPENSSH', 'PRIVATE', 'KEY'].join(' ');
const ARMOUR_BEGIN = `-----BEGIN ${ARMOUR_LABEL}-----`;
const ARMOUR_END = `-----END ${ARMOUR_LABEL}-----`;
const AUTH_MAGIC = 'openssh-key-v1\0';

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0, 0);
  return out;
}

/** SSH wire `string`: uint32 length + bytes. */
function sshString(value: Buffer | string): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return Buffer.concat([u32(bytes.length), bytes]);
}

export function ed25519PublicBlob(publicKey: Buffer): Buffer {
  if (publicKey.length !== 32) throw new RangeError('ed25519 public key must be 32 bytes');
  return Buffer.concat([sshString(ED25519_KEY_TYPE), sshString(publicKey)]);
}

/** `SHA256:<43 base64 chars>` of a public key blob. */
export function fingerprintSha256(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

export interface PublicKeyLine {
  readonly type: string;
  readonly blob: Buffer;
  /** `<type> <base64>`, without the comment. */
  readonly key: string;
  readonly comment: string | null;
  readonly fingerprint: string;
}

const KEY_TYPE_RE =
  /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com|ssh-dss)$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Parses one OpenSSH public key line (`<type> <base64> [comment]`). Returns null for anything else (an options
 * prefix, a private key, several lines, a blob whose embedded type differs from the label). The server checks the
 * key again; this only catches mistakes early and gives the fingerprint.
 */
export function parsePublicKeyLine(text: string): PublicKeyLine | null {
  const line = text.replace(/^﻿/, '').trim();
  if (line === '' || /[\r\n]/.test(line)) return null;
  const [type, base64, ...rest] = line.split(/[ \t]+/);
  if (type === undefined || base64 === undefined || !KEY_TYPE_RE.test(type) || !BASE64_RE.test(base64)) return null;
  const blob = Buffer.from(base64, 'base64');
  if (blob.length < 8) return null;
  const typeLength = blob.readUInt32BE(0);
  if (typeLength > blob.length - 4 || blob.subarray(4, 4 + typeLength).toString('latin1') !== type) return null;
  const comment = rest.join(' ').trim();
  return {
    type,
    blob,
    key: `${type} ${blob.toString('base64')}`,
    comment: comment === '' ? null : comment,
    fingerprint: fingerprintSha256(blob),
  };
}

const PRIVATE_ARMOUR_RE = new RegExp(`-----BEGIN [A-Z0-9 ]*${['PRIVATE', 'KEY'].join(' ')}-----`);

/** True when the text looks like a private key (never uploaded or printed). */
export function looksLikePrivateKey(text: string): boolean {
  return PRIVATE_ARMOUR_RE.test(text) || text.includes('PuTTY-User-Key-File');
}

export interface GeneratedKeyPair {
  /** `ssh-ed25519 <base64> <comment>` + newline (the `.pub` file). */
  readonly publicLine: string;
  /** The armoured `openssh-key-v1` private key + newline (the 0600 file). */
  readonly privatePem: string;
  readonly fingerprint: string;
}

/** Raw 32-byte seed and public key of a fresh ed25519 key pair. */
function rawEd25519(): { seed: Buffer; publicKey: Buffer } {
  const { privateKey } = generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' });
  if (typeof jwk.d !== 'string' || typeof jwk.x !== 'string') throw new Error('ed25519 export failed');
  return { seed: Buffer.from(jwk.d, 'base64url'), publicKey: Buffer.from(jwk.x, 'base64url') };
}

/**
 * Serialises an ed25519 key pair as an unencrypted `openssh-key-v1` private key. `checkInt` is the random
 * integer OpenSSH writes twice in the private section; exposed for deterministic tests.
 */
export function encodeOpenSshPrivateKey(
  seed: Buffer,
  publicKey: Buffer,
  comment: string,
  checkInt: number = randomBytes(4).readUInt32BE(0),
): string {
  if (seed.length !== 32) throw new RangeError('ed25519 seed must be 32 bytes');
  const blob = ed25519PublicBlob(publicKey);
  const unpadded = Buffer.concat([
    u32(checkInt),
    u32(checkInt),
    sshString(ED25519_KEY_TYPE),
    sshString(publicKey),
    sshString(Buffer.concat([seed, publicKey])),
    sshString(comment),
  ]);
  // Pad to the cipher block size ("none": 8) with 1, 2, 3, …
  const padLength = (8 - (unpadded.length % 8)) % 8;
  const padding = Buffer.from(Array.from({ length: padLength }, (_, i) => i + 1));
  const body = Buffer.concat([
    Buffer.from(AUTH_MAGIC, 'latin1'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    u32(1),
    sshString(blob),
    sshString(Buffer.concat([unpadded, padding])),
  ]);
  const base64 = body.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += 70) lines.push(base64.slice(i, i + 70));
  return `${ARMOUR_BEGIN}\n${lines.join('\n')}\n${ARMOUR_END}\n`;
}

/** A fresh ed25519 key pair in OpenSSH formats. The comment must be one line (it ends up in both files). */
export function generateEd25519KeyPair(comment: string): GeneratedKeyPair {
  const safeComment = comment.replace(/[\r\n]+/g, ' ').trim();
  const { seed, publicKey } = rawEd25519();
  const blob = ed25519PublicBlob(publicKey);
  try {
    return {
      publicLine: `${ED25519_KEY_TYPE} ${blob.toString('base64')}${safeComment === '' ? '' : ` ${safeComment}`}\n`,
      privatePem: encodeOpenSshPrivateKey(seed, publicKey, safeComment),
      fingerprint: fingerprintSha256(blob),
    };
  } finally {
    seed.fill(0);
  }
}
