import { z } from "zod";
import { ensure, parse } from "./validation.js";

export const ASSET_TYPES: Record<string, string> = {
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".pdf": "application/pdf",
};
const safePath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/)
  .refine((key) =>
    key.split("/").every((c) => !c.endsWith(".") && !/^(con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(c)),
  );
export const assetName = safePath.refine(
  (name) =>
    !name.startsWith("_pk") &&
    Object.hasOwn(ASSET_TYPES, name.slice(name.lastIndexOf(".")).toLowerCase()),
);
export const sourceName = safePath.refine((name) => {
  if (name.startsWith("public/")) return assetName.safeParse(name.slice(7)).success;
  return (
    /^(server|client|shared)\/.+\.(ts|tsx|js|jsx|css|json)$/.test(name) &&
    !name.split("/").includes("node_modules")
  );
});
const binary = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
export const archive = z.record(sourceName, binary).refine((o) => {
  const paths = Object.keys(o);
  return (
    paths.length <= 512 &&
    paths.includes("server/index.ts") &&
    paths.includes("client/index.tsx") &&
    new Set(paths.map((p) => p.toLowerCase())).size === paths.length
  );
}, "Invalid source archive");
export type Archive = z.infer<typeof archive>;
// Format 1 contains its SDK. Format 2 links against the host's v1 runtime.
export const uiStyles = "/* pierkit:ui-v1 */";
const artifact = z.strictObject({
  format: z.union([z.literal(1), z.literal(2)]),
  client: z.string().min(1).max(5_000_000),
  css: z.string().max(2_000_000),
  server: z.string().min(1).max(3_000_000),
  assets: z.record(assetName, binary),
});
export type Artifact = z.infer<typeof artifact>;
export const MAX_DEPLOY = 20 * 1024 * 1024;
export function checkArtifact(raw: unknown) {
  const result = parse(artifact, raw);
  ensure(Object.keys(result.assets).length <= 256, "Maximum 256 static assets.");
  ensure(
    Buffer.byteLength(JSON.stringify(result)) <= 12 * 1024 * 1024,
    "Compiled app exceeds 12 MiB.",
    413,
  );
  return result;
}
export const secretName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
export const secrets = z
  .record(secretName, z.string().max(32768))
  .refine(
    (s) => Object.keys(s).length <= 100 && JSON.stringify(s).length <= 131072,
    "Secrets exceed the limit.",
  );
