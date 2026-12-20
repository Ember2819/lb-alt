import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const random = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const digest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Bind each ciphertext to a purpose and its owning app or query. */
export function seal(key: Buffer, context: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal<T>(key: Buffer, context: string, value: string): T {
  const bytes = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
}
