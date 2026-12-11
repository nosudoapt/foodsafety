import { test } from "node:test";
import assert from "node:assert/strict";
import { base32Decode, base32Encode, newTotpSecret, otpauthUri, totpCode, verifyTotp } from "../src/lib/totp";

// RFC 6238 Appendix B vectors (SHA-1, secret "12345678901234567890"), last 6 digits.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));
test("matches RFC 6238 SHA-1 test vectors", () => {
  const vectors: Array<[number, string]> = [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]];
  for (const [seconds, code] of vectors) assert.equal(totpCode(RFC_SECRET, Math.floor(seconds / 30)), code, String(seconds));
});

test("base32 round-trips", () => {
  const secret = newTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Encode(base32Decode(secret)), secret);
  assert.throws(() => base32Decode("0189"));
});

test("accepts current and adjacent steps, rejects others and malformed input", () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 1000 / 30);
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now), step);
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now), step - 1);
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now), step + 1);
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 3), now), null);
  assert.equal(verifyTotp(RFC_SECRET, "12345", now), null);
  assert.equal(verifyTotp(RFC_SECRET, "abcdef", now), null);
});

test("a used code cannot be replayed", () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 1000 / 30);
  const code = totpCode(RFC_SECRET, step);
  const first = verifyTotp(RFC_SECRET, code, now);
  assert.equal(first, step);
  assert.equal(verifyTotp(RFC_SECRET, code, now, 1, first as number), null);
});

test("otpauth URI carries the secret and issuer", () => {
  const uri = otpauthUri("ABCDEFGH", "a@b.com", "FoodSafe");
  assert.ok(uri.startsWith("otpauth://totp/FoodSafe%3Aa%40b.com?secret=ABCDEFGH"));
  assert.ok(uri.includes("issuer=FoodSafe"));
});
