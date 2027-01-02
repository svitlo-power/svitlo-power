/**
 * Detects whether a stored reporter token is the legacy HS256 token.
 *
 * This is derived from the stored value on read; no new database field is
 * required. Identity-signed reporter tokens use RS256, legacy tokens HS256.
 */
export function isLegacyReporterToken(token: string | null): boolean {
  if (!token) return false;
  const [encodedHeader] = token.split(".");
  if (!encodedHeader) return false;
  try {
    const header = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    ) as { alg?: unknown };
    return header.alg === "HS256";
  } catch {
    return false;
  }
}
