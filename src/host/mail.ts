import nodemailer from "nodemailer";
import { z } from "zod";
import { ensure, Problem } from "../runtime/validation.js";
import type { Settings } from "./config.js";

export type Delivery = { to: string; code: string; host: string; cli: boolean };
export type Mailer = (message: Delivery) => Promise<void>;
type SMTP = NonNullable<Settings["smtp"]>;
type WorkOS = NonNullable<Settings["workos"]>;
type Resend = NonNullable<Settings["resend"]>;
export function transport(config: SMTP) {
  const secure = config.secure ?? config.port === 465;
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure,
    requireTLS: !secure && !config.allowInsecure,
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    tls: { minVersion: "TLSv1.2" },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}
function content({ host, code, cli }: Delivery) {
  const target = cli ? "the Pierkit CLI for " + host : host;
  return {
    subject: `Sign in to ${target}`,
    text: `Enter this code to sign in to ${target}.\n\n${code}\n\nIt expires in 10 minutes and works once. Never send it to anyone. If you didn't request this code, ignore this message.`,
    html: `<main style="font-family:sans-serif;max-width:440px;padding:32px;color:#142b2a"><strong>Pierkit</strong><h2>Sign in to ${target}</h2><p>Your one-time code is</p><p style="font:600 32px monospace;letter-spacing:6px;">${code}</p><p>This code expires in 10 minutes. Never send it to anyone.</p><p>If you didn't request it, you can safely ignore this email.</p></main>`,
  };
}
export function smtpMailer(config: SMTP): Mailer {
  const smtp = transport(config);
  return async (message) => {
    await smtp.sendMail({
      from: { name: "Pierkit", address: config.from },
      to: message.to,
      ...content(message),
    });
  };
}

type SendRequest = typeof fetch;
function api(send: SendRequest, url: string, key?: string, body?: object) {
  return send(url, {
    method: body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      "user-agent": "Pierkit/1",
      ...(key ? { authorization: "Bearer " + key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}
export function resendMailer(config: Resend, send: SendRequest = fetch): Mailer {
  return async (message) => {
    const response = await api(send, "https://api.resend.com/emails", config.apiKey, {
      from: `Pierkit <${config.from}>`,
      to: [message.to],
      ...content(message),
    });
    await response.body?.cancel();
    ensure(response.ok, `Resend delivery failed (HTTP ${response.status}).`, 502);
  };
}
const created = z.object({
  object: z.literal("magic_auth"),
  email: z.string(),
  code: z.string().regex(/^\d{6}$/),
  radar_auth_attempt_id: z.string().max(256).optional(),
});
const verified = z.object({
  user: z.object({ email: z.string(), email_verified: z.literal(true) }),
  authentication_method: z.literal("MagicAuth").optional(),
  impersonator: z.null().optional(),
  access_token: z.string().min(1),
});
const base = "https://api.workos.com/user_management/";
export class MagicAuth {
  constructor(
    private config: WorkOS,
    private fetcher: SendRequest = fetch,
  ) {}
  async issue(email: string) {
    const response = await api(this.fetcher, base + "magic_auth", this.config.apiKey, { email });
    ensure(response.ok, `WorkOS delivery failed (HTTP ${response.status}).`, 502);
    const result = created.safeParse(await response.json());
    ensure(
      result.success && result.data.email.toLowerCase() === email,
      "WorkOS did not create a code for this address.",
      502,
    );
    return { code: result.data.code, attempt: result.data.radar_auth_attempt_id };
  }
  async authenticate(email: string, code: string, attempt?: string) {
    const response = await api(this.fetcher, base + "authenticate", undefined, {
      client_id: this.config.clientId,
      client_secret: this.config.apiKey,
      grant_type: "urn:workos:oauth:grant-type:magic-auth:code",
      code,
      email,
      radar_auth_attempt_id: attempt,
    }).catch(() => {
      throw new Problem(503, "WorkOS is unavailable. Request another code shortly.");
    });
    ensure(response.ok, "WorkOS could not confirm this code. Request a new one.", 401, "invalid_code");
    const result = verified.safeParse(await response.json());
    ensure(
      result.success && result.data.user.email.toLowerCase() === email,
      "WorkOS did not verify this email.",
      401,
      "invalid_code",
    );
    // The provider tokens never cross into the app or browser. Pierkit issues a host-bound session.
  }
}
export async function checkProvider(settings: Settings, send: SendRequest = fetch) {
  if (settings.workos) {
    const r = await api(send, base + "users?limit=1", settings.workos.apiKey);
    await r.body?.cancel();
    ensure(
      r.ok,
      `WorkOS rejected the key check (HTTP ${r.status}). Check the environment key and user read access.`,
    );
    return "WorkOS key accepted. Complete one sign-in to verify Magic Auth and the client ID.";
  }
  if (settings.resend) {
    const r = await api(send, "https://api.resend.com/domains?limit=100", settings.resend.apiKey);
    const result = (await r.json()) as { name?: string; data?: { name: string; status: string }[] };
    if ([401, 403].includes(r.status) && result.name === "restricted_api_key") {
      return "Resend sending-only key detected. Complete one sign-in to verify sender permissions.";
    }
    ensure(r.ok, `Resend rejected the key check (HTTP ${r.status}).`);
    const domain = settings.resend.from.split("@")[1];
    ensure(
      result.data?.some((d) => d.name === domain && d.status === "verified"),
      "Verify the sender domain in Resend.",
    );
    return "Resend sender domain verified.";
  }
  try {
    await transport(settings.smtp!).verify();
    return "SMTP connection and authentication OK.";
  } catch (e) {
    const code = (e as { code?: string }).code || "unavailable";
    throw new Error(`SMTP verification failed (${code}). Check host, TLS, port and credentials.`);
  }
}
