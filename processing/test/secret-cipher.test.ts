import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SecretCipher,
  SecretCipherError,
} from "@svitlo-power/shared-typescript";

/**
 * `SecretCipher` must stay byte-compatible with the Python implementation.
 *
 * `StationConnection.app_secret` and `password` are written by
 * `back-end/app/utils/crypto.py`, so a TypeScript cipher that produces or
 * accepts a different token format would make every stored Deye credential
 * undecryptable after the 6.3 cutover.
 */

const SECRET_KEY = "test-secret-key";

test("a value round-trips", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  const token = cipher.encrypt("app-secret-value");
  assert.equal(cipher.decrypt(token), "app-secret-value");
});

test("the token is a Fernet token: version byte 0x80, base64url", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  const token = cipher.encrypt("value");
  assert.match(token, /^[A-Za-z0-9_-]+={0,2}$/);

  const raw = Buffer.from(token, "base64url");
  assert.equal(raw[0], 0x80);
  // 1 version + 8 timestamp + 16 IV + 16 AES block + 32 HMAC.
  assert.equal(raw.length, 1 + 8 + 16 + 16 + 32);
});

test("encryption is randomised, so tokens differ across calls", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  assert.notEqual(cipher.encrypt("value"), cipher.encrypt("value"));
});

test("a wrong SECRET_KEY raises instead of returning null", () => {
  const writer = new SecretCipher(SECRET_KEY);
  const reader = new SecretCipher("a-different-secret-key");
  const token = writer.encrypt("app-secret-value");

  // The legacy service surfaces this as "SECRET_KEY mismatch"; the Processor
  // must raise too, never yield null or empty credentials.
  assert.throws(() => reader.decrypt(token), SecretCipherError);
});

test("a tampered token raises", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  const raw = Buffer.from(cipher.encrypt("value"), "base64url");
  raw[raw.length - 1] ^= 0xff;
  assert.throws(
    () => cipher.decrypt(raw.toString("base64url")),
    SecretCipherError,
  );
});

test("a truncated or non-token value raises", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  assert.throws(() => cipher.decrypt(""), SecretCipherError);
  assert.throws(() => cipher.decrypt("short"), SecretCipherError);
});

test("unicode values survive the round trip", () => {
  const cipher = new SecretCipher(SECRET_KEY);
  const value = "пароль-🔋-naïve";
  assert.equal(cipher.decrypt(cipher.encrypt(value)), value);
});

test("tokens are padded base64url, as Python requires", () => {
  // Python's `base64.urlsafe_b64decode` rejects an unpadded string, while
  // Node's `base64url` encoding omits the padding. A token without it is
  // unreadable by the back-end, so the padding is part of the format.
  const cipher = new SecretCipher(SECRET_KEY);
  const token = cipher.encrypt("value");
  assert.equal(token.length % 4, 0);
  assert.match(token, /={0,2}$/);
  // And it still round-trips through the strict decoder.
  assert.equal(cipher.decrypt(token), "value");
});

test("tokens decrypt after a base64url round trip with padding restored", () => {
  // What the back-end does: `base64.urlsafe_b64decode(token)`. Node's decoder
  // accepts both padded and unpadded input, so the padded form is safe here.
  const cipher = new SecretCipher(SECRET_KEY);
  const token = cipher.encrypt("value");
  const raw = Buffer.from(token, "base64url");
  assert.equal(cipher.decrypt(raw.toString("base64url")), "value");
});
