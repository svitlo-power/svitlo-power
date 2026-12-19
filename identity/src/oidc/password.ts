import argon2 from "argon2";
import bcrypt from "bcryptjs";

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  timeCost: 3,
  memoryCost: 65536,
  parallelism: 1,
} as const;

export async function verifyPassword(
  plaintext: string,
  hash: string,
): Promise<boolean> {
  if (!plaintext || !hash) return false;
  if (/^\$2[aby]\$/.test(hash)) return bcrypt.compare(plaintext, hash);
  if (hash.startsWith("$argon2id$")) return argon2.verify(hash, plaintext);
  return false;
}

export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

export function needsPasswordRehash(hash: string): boolean {
  return !hash.startsWith("$argon2id$");
}
