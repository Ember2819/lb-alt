import { readFileSync } from "node:fs";
import { z } from "zod";
import { ensure, parse, Problem } from "../runtime/validation.js";

export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(245)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/,
    "Enter a DNS name without scheme or port.",
  );
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const allowed = z.union([
  email,
  z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (v) => v.startsWith("@") && domain.safeParse(v.slice(1)).success,
      "Use an email or @example.org.",
    ),
]);
export const slug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/, "Choose a lowercase DNS label up to 48 characters.")
  .refine(
    (s) =>
      ![
        "console",
        "admin",
        "www",
        "api",
        "mail",
        "smtp",
        "autodiscover",
        "autoconfig",
        "wpad",
        "localhost",
        "ftp",
        "ns1",
        "ns2",
        "mta-sts",
        "_acme-challenge",
      ].includes(s) && !s.startsWith("xn--"),
    "Reserved app name.",
  );
export const policySchema = z.strictObject({
  mode: z.enum(["private", "signed", "public"]),
  allow: z
    .array(allowed)
    .max(500)
    .transform((a) => [...new Set(a)]),
});
export type Policy = z.infer<typeof policySchema>;
export const settings = z
  .strictObject({
    domain: domain.refine((d) => d.length <= 204, "Leave room for app names in the DNS hostname."),
    admins: z.array(email).min(1).max(100),
    key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    tls: z.enum(["public", "internal", "external"]).default("public"),
    workos: z
      .strictObject({
        clientId: z
          .string()
          .trim()
          .regex(/^client_[a-zA-Z0-9_-]+$/),
        apiKey: z
          .string()
          .trim()
          .regex(/^sk_[a-zA-Z0-9_.-]+$/),
      })
      .optional(),
    resend: z
      .strictObject({
        apiKey: z
          .string()
          .trim()
          .regex(/^re_[a-zA-Z0-9_.-]+$/),
        from: email,
      })
      .optional(),
    smtp: z
      .strictObject({
        host: z.string().min(1).max(253),
        port: z.number().int().min(1).max(65535),
        from: email,
        user: z.string().optional(),
        password: z.string().optional(),
        secure: z.boolean().optional(),
        allowInsecure: z.boolean().optional(),
      })
      .optional(),
    google: z.strictObject({ clientId: z.string().min(1), clientSecret: z.string().min(1) }).optional(),
    network: z.boolean().default(true),
    maxApps: z.number().int().min(1).max(5000).default(100),
    maxWarm: z.number().int().min(1).max(100).default(8),
    workerIdleSeconds: z.number().int().min(0).max(3600).optional(),
    databaseMiB: z.number().int().min(1).max(102400).default(512),
    history: z.number().int().min(1).max(50).default(5),
    sessionHours: z.number().int().min(1).max(2160).default(168),
    customDomains: z.boolean().default(true),
  })
  .refine(
    (c) => [c.workos, c.resend, c.smtp].filter(Boolean).length === 1,
    "Select exactly one email provider (workos, resend or smtp).",
  );
export const provider = (settings: Settings) =>
  settings.workos ? "WorkOS Magic Auth" : settings.resend ? "Resend" : "SMTP";
export type Settings = z.infer<typeof settings>;
export function readSettings(file: string | number) {
  const contents = readFileSync(file, "utf8");
  try {
    const value: unknown = JSON.parse(contents);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {}
  // JSON.parse may include snippets of the secret in a syntax error.
  throw new Problem(400, "Invalid host configuration. Use one valid JSON object.");
}
export function loadSettings(file: string) {
  const config = parse(settings, readSettings(file));
  ensure(Buffer.from(config.key, "base64url").length === 32, "Invalid master key.");
  return config;
}
export type Mode = {
  local: boolean;
  /** Used only by tests and the loopback developer server. */
  httpPort?: number;
};
export function permit(policy: Policy, address: string) {
  return (
    policy.mode !== "private" ||
    policy.allow.includes(address) ||
    policy.allow.includes("@" + address.split("@")[1])
  );
}
export function normalizePolicy(policy: Policy) {
  const result = parse(policySchema, policy);
  ensure(
    result.mode !== "private" || result.allow.length,
    "Private apps need at least one allowed email or domain.",
  );
  return result;
}
export function validateAccess(policy: Policy, requiresLogin: boolean) {
  ensure(
    !(requiresLogin && policy.mode === "public"),
    "This app requires sign-in. Choose a private allowlist or signed-in access.",
  );
}
