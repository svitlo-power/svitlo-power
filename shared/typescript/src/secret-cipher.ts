import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";

/**
 * Raised when ciphertext cannot be authenticated with the configured key.
 *
 * The Python `SecretCipher` lets `cryptography.fernet.InvalidToken` propagate;
 * this is the TypeScript equivalent. Callers must surface it as a
 * configuration error (a `SECRET_KEY` mismatch), never as "no credentials".
 */
export class SecretCipherError extends Error {
  constructor(message = "Unable to decrypt value: SECRET_KEY mismatch") {
    super(message);
    this.name = "SecretCipherError";
  }
}

/**
 * Fernet-compatible symmetric encryption for credentials at rest.
 *
 * `StationConnection.app_secret` and `password` are written by the Python
 * back-end with `app.utils.crypto.SecretCipher`, which derives a Fernet key as
 * `base64url(sha256(SECRET_KEY))`. Fernet is AES-128-CBC with PKCS#7 padding
 * and an HMAC-SHA256 token, so the format is reimplemented here rather than
 * adding a dependency:
 *
 * ```
 * base64url( 0x80 || timestamp(8, big endian) || IV(16) || ciphertext || HMAC-SHA256(32) )
 * ```
 *
 * The HMAC covers everything before it, which is what makes a wrong
 * `SECRET_KEY` an authentication failure instead of garbage plaintext.
 */
export class SecretCipher {
  /**
   * Fernet splits the 32-byte SHA-256 digest in half:
   *
   * - `signing_key = digest[:16]` ? HMAC-SHA256 over the token body
   * - `encryption_key = digest[16:]` ? AES-128-CBC
   *
   * Using the full digest for either half produces tokens the Python back-end
   * cannot read, which would make every stored Deye credential undecryptable
   * after the 6.3 cutover.
   */
  private readonly signingKey: Buffer;
  private readonly encryptionKey: Buffer;

  constructor(secretKey: string) {
    const digest = createHash("sha256").update(secretKey, "utf8").digest();
    this.signingKey = digest.subarray(0, 16);
    this.encryptionKey = digest.subarray(16, 32);
  }

  encrypt(value: string): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv("aes-128-cbc", this.encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);

    const timestamp = Buffer.alloc(8);
    timestamp.writeBigUInt64BE(BigInt(Date.now()) / 1000n);

    const body = Buffer.concat([
      Buffer.from([0x80]),
      timestamp,
      iv,
      ciphertext,
    ]);
    // Padded base64url: Python's `base64.urlsafe_b64decode` rejects an
    // unpadded string, and Node's `base64url` encoding omits the padding.
    return Buffer.concat([body, this.sign(body)])
      .toString("base64url")
      .padEnd(Math.ceil((body.length + 32) / 3) * 4, "=");
  }

  decrypt(value: string): string {
    const token = Buffer.from(value, "base64url");
    // 1 version + 8 timestamp + 16 IV + at least one AES block + 32 HMAC.
    if (token.length < 1 + 8 + 16 + 16 + 32) {
      throw new SecretCipherError();
    }

    const body = token.subarray(0, token.length - 32);
    const supplied = token.subarray(token.length - 32);
    if (!supplied.equals(this.sign(body))) {
      throw new SecretCipherError();
    }

    const iv = body.subarray(9, 25);
    const ciphertext = body.subarray(25);
    const decipher = createDecipheriv("aes-128-cbc", this.encryptionKey, iv);
    try {
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      // A token can carry a valid HMAC yet still fail to unpad; treat both as
      // an authentication failure so callers only handle one error type.
      throw new SecretCipherError();
    }
  }

  private sign(body: Buffer): Buffer {
    return createHmac("sha256", this.signingKey).update(body).digest();
  }
}
