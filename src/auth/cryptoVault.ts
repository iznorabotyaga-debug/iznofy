// Pure deterministic TypeScript cryptography for IZNOFY E2E Cloud Accounts.
// Works identically across Windows Edge WebView, Android HTTP localhost WebView, and HTTPS browsers
// without requiring window.crypto.subtle secure-context availability.

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const enc = new TextEncoder();
const dec = new TextDecoder();

export function utf8ToBytes(str: string): Uint8Array {
  return enc.encode(str);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return dec.decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < len; i++) {
    out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(msg: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLenHi = Math.floor((msg.length * 8) / 0x100000000);
  const bitLenLo = (msg.length * 8) >>> 0;
  const padLen = (msg.length + 9 + 63) & ~63;
  const padded = new Uint8Array(padLen);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padLen - 8, bitLenHi, false);
  dv.setUint32(padLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0, false);
  odv.setUint32(4, h1, false);
  odv.setUint32(8, h2, false);
  odv.setUint32(12, h3, false);
  odv.setUint32(16, h4, false);
  odv.setUint32(20, h5, false);
  odv.setUint32(24, h6, false);
  odv.setUint32(28, h7, false);
  return out;
}

export function sha256Hex(str: string): string {
  return bytesToHex(sha256Bytes(utf8ToBytes(str)));
}

export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  let k = key;
  if (k.length > blockSize) {
    k = sha256Bytes(k);
  }
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);
  ipad.fill(0x36);
  opad.fill(0x5c);
  for (let i = 0; i < k.length; i++) {
    ipad[i] ^= k[i];
    opad[i] ^= k[i];
  }
  const inner = new Uint8Array(blockSize + data.length);
  inner.set(ipad, 0);
  inner.set(data, blockSize);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(blockSize + 32);
  outer.set(opad, 0);
  outer.set(innerHash, blockSize);
  return sha256Bytes(outer);
}

export function pbkdf2Sha256(
  password: string,
  salt: Uint8Array,
  iterations = 24000,
  dkLen = 64
): Uint8Array {
  const pwdBytes = utf8ToBytes(password);
  const blocks = Math.ceil(dkLen / 32);
  const out = new Uint8Array(blocks * 32);

  for (let b = 1; b <= blocks; b++) {
    const saltBlock = new Uint8Array(salt.length + 4);
    saltBlock.set(salt, 0);
    saltBlock[salt.length] = (b >>> 24) & 0xff;
    saltBlock[salt.length + 1] = (b >>> 16) & 0xff;
    saltBlock[salt.length + 2] = (b >>> 8) & 0xff;
    saltBlock[salt.length + 3] = b & 0xff;

    let u = hmacSha256(pwdBytes, saltBlock);
    const t = new Uint8Array(u);
    for (let i = 1; i < iterations; i++) {
      u = hmacSha256(pwdBytes, u);
      for (let j = 0; j < 32; j++) {
        t[j] ^= u[j];
      }
    }
    out.set(t, (b - 1) * 32);
  }
  return out.subarray(0, dkLen);
}

function rotl32(v: number, c: number): number {
  return ((v << c) | (v >>> (32 - c))) >>> 0;
}

function quarterRound(x: Uint32Array, a: number, b: number, c: number, d: number): void {
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl32(x[d] ^ x[a], 16);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl32(x[b] ^ x[c], 12);
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl32(x[d] ^ x[a], 8);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl32(x[b] ^ x[c], 7);
}

// RFC 8439 ChaCha20 256-bit stream cipher
export function chacha20Xor(key32: Uint8Array, nonce12: Uint8Array, input: Uint8Array): Uint8Array {
  const kdv = new DataView(key32.buffer, key32.byteOffset, 32);
  const ndv = new DataView(nonce12.buffer, nonce12.byteOffset, 12);
  const out = new Uint8Array(input.length);
  const state = new Uint32Array(16);
  const work = new Uint32Array(16);
  const blockBytes = new Uint8Array(64);
  const bdv = new DataView(blockBytes.buffer);

  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) state[4 + i] = kdv.getUint32(i * 4, true);
  state[13] = ndv.getUint32(0, true);
  state[14] = ndv.getUint32(4, true);
  state[15] = ndv.getUint32(8, true);

  let counter = 1;
  for (let pos = 0; pos < input.length; pos += 64) {
    state[12] = counter >>> 0;
    counter++;
    work.set(state);
    for (let r = 0; r < 10; r++) {
      quarterRound(work, 0, 4, 8, 12);
      quarterRound(work, 1, 5, 9, 13);
      quarterRound(work, 2, 6, 10, 14);
      quarterRound(work, 3, 7, 11, 15);
      quarterRound(work, 0, 5, 10, 15);
      quarterRound(work, 1, 6, 11, 12);
      quarterRound(work, 2, 7, 8, 13);
      quarterRound(work, 3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i++) {
      bdv.setUint32(i * 4, (work[i] + state[i]) >>> 0, true);
    }
    const chunkLen = Math.min(64, input.length - pos);
    for (let i = 0; i < chunkLen; i++) {
      out[pos + i] = input[pos + i] ^ blockBytes[i];
    }
  }
  return out;
}

export interface DerivedAccountKeys {
  authKeyHex: string;
  encKeyHex: string;
  verifierHex: string;
  vaultSlot: string;
}

export function deriveAccountKeys(password: string, saltHex: string): DerivedAccountKeys {
  const salt = hexToBytes(saltHex);
  const dk = pbkdf2Sha256(password, salt, 24000, 64);
  const authKey = dk.subarray(0, 32);
  const encKey = dk.subarray(32, 64);
  const verifier = sha256Bytes(authKey);
  const vaultBytes = hmacSha256(authKey, utf8ToBytes('iznofy-private-vault-v1'));
  return {
    authKeyHex: bytesToHex(authKey),
    encKeyHex: bytesToHex(encKey),
    verifierHex: bytesToHex(verifier),
    vaultSlot: bytesToUuid(vaultBytes),
  };
}

export function bytesToUuid(b: Uint8Array): string {
  const copy = new Uint8Array(16);
  copy.set(b.subarray(0, 16));
  copy[6] = (copy[6] & 0x0f) | 0x50;
  copy[8] = (copy[8] & 0x3f) | 0x80;
  const h = bytesToHex(copy);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function deriveSlotUuid(namespace: string, identifier: string): string {
  const hash = sha256Bytes(utf8ToBytes(`${namespace}:${identifier.trim().toLowerCase()}`));
  return bytesToUuid(hash);
}

const SHARE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function deterministicCodeFromSeed(prefix: 'IZN' | 'IZP', seed: string): string {
  const h = sha256Bytes(utf8ToBytes(`iznofy-code:${prefix}:${seed}`));
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars += SHARE_ALPHABET[h[i] % SHARE_ALPHABET.length];
  }
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

// Authenticated Encrypt-then-MAC (ChaCha20-256 + HMAC-SHA256)
export function encryptVaultJson(encKeyHex: string, jsonPayload: string): string {
  const encKey = hexToBytes(encKeyHex);
  const cipherKey = hmacSha256(encKey, utf8ToBytes('cipher'));
  const macKey = hmacSha256(encKey, utf8ToBytes('mac'));
  const nonce = randomBytes(12);
  const plain = utf8ToBytes(jsonPayload);
  const ciphertext = chacha20Xor(cipherKey, nonce, plain);

  const macInput = new Uint8Array(12 + ciphertext.length);
  macInput.set(nonce, 0);
  macInput.set(ciphertext, 12);
  const tag = hmacSha256(macKey, macInput);

  return JSON.stringify({
    v: 1,
    n: bytesToHex(nonce),
    c: bytesToBase64(ciphertext),
    t: bytesToHex(tag),
  });
}

export function decryptVaultJson(encKeyHex: string, envelopeStr: string): string {
  const parsed = JSON.parse(envelopeStr);
  if (!parsed || parsed.v !== 1 || !parsed.n || !parsed.c || !parsed.t) {
    throw new Error('Повреждённый контейнер шифрования');
  }
  const encKey = hexToBytes(encKeyHex);
  const cipherKey = hmacSha256(encKey, utf8ToBytes('cipher'));
  const macKey = hmacSha256(encKey, utf8ToBytes('mac'));
  const nonce = hexToBytes(parsed.n);
  const ciphertext = base64ToBytes(parsed.c);
  const expectedTag = hexToBytes(parsed.t);

  const macInput = new Uint8Array(12 + ciphertext.length);
  macInput.set(nonce, 0);
  macInput.set(ciphertext, 12);
  const actualTag = hmacSha256(macKey, macInput);

  let diff = expectedTag.length ^ actualTag.length;
  for (let i = 0; i < Math.min(expectedTag.length, actualTag.length); i++) {
    diff |= expectedTag[i] ^ actualTag[i];
  }
  if (diff !== 0) {
    throw new Error('Неверный ключ шифрования или повреждённые данные');
  }

  const plain = chacha20Xor(cipherKey, nonce, ciphertext);
  return bytesToUtf8(plain);
}
