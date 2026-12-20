import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { digest, random } from "../runtime/crypto.js";
import { ensure, Problem } from "../runtime/validation.js";
import type { Identity } from "../sdk/protocol.js";
import { permit } from "./config.js";
import type { Http } from "./http.js";
import { MagicAuth, resendMailer, smtpMailer, type Mailer } from "./mail.js";
import type { App, Principal, Store } from "./store.js";

type Session = { user: string; email: string | null };
export const scopeOf = (app?: App) => app?.id ?? "console";
export class Auth {
  readonly deliveries = new Set<Promise<void>>();
  private mail?: Mailer;
  private magic?: MagicAuth;
  constructor(
    readonly store: Store,
    mail?: Mailer,
    send: typeof fetch = fetch,
  ) {
    const config = store.config;
    if (config.workos) this.magic = new MagicAuth(config.workos, send);
    else
      this.mail = mail ?? (config.resend ? resendMailer(config.resend, send) : smtpMailer(config.smtp!));
  }
  private mac(text: string) {
    return createHmac("sha256", this.store.key).update(text).digest();
  }
  account(address: string): Identity {
    return {
      userId:
        "usr_" +
        this.mac("identity:" + address)
          .toString("base64url")
          .slice(0, 24),
      email: address,
      isSignedIn: true,
      isGuest: false,
    };
  }
  allowed(app: App | undefined, address: string) {
    if (!app) return this.store.config.admins.includes(address);
    const member = this.store.db
      .prepare("SELECT decision FROM members WHERE app=? AND email=?")
      .get(app.id, address);
    return member?.decision !== "denied" && permit(app.policy, address);
  }
  session(h: Http, app?: App): Identity | null {
    const cookie = h.cookie();
    if (!cookie) return null;
    const row = this.store.db
      .prepare("SELECT user,email FROM sessions WHERE hash=? AND scope=? AND host=? AND expires>?")
      .get(digest(cookie), scopeOf(app), h.host, Date.now()) as Session | undefined;
    if (!row || (row.email && !this.allowed(app, row.email))) return null;
    if (!row.email && app?.policy.mode !== "public") return null;
    return { userId: row.user, email: row.email, isGuest: !row.email, isSignedIn: !!row.email };
  }
  issue(h: Http, identity: Identity, app?: App) {
    const cookie = random();
    const seconds = app ? this.store.config.sessionHours * 3600 : 12 * 3600;
    this.store.transaction(() => {
      this.revoke(h);
      this.store.db
        .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?)")
        .run(
          digest(cookie),
          scopeOf(app),
          h.host,
          identity.userId,
          identity.email,
          Date.now() + seconds * 1000,
        );
      if (app && identity.email)
        this.store.db
          .prepare(
            `INSERT INTO members VALUES(?,?,'seen',?)
        ON CONFLICT(app,email) DO UPDATE SET lastSeen=excluded.lastSeen,decision='seen'`,
          )
          .run(app.id, identity.email, Date.now());
      if (identity.email) this.store.audit(identity.email, "login", h.host);
    });
    h.setCookie(cookie, seconds);
    return identity;
  }
  guest(h: Http, app: App) {
    ensure(app.policy.mode === "public", "Sign in required.", 401, "login_required");
    return this.issue(
      h,
      { userId: "gst_" + random(18), isGuest: true, isSignedIn: false, email: null },
      app,
    );
  }
  revoke(h: Http) {
    const cookie = h.cookie();
    if (cookie)
      this.store.db.prepare("DELETE FROM sessions WHERE hash=? AND host=?").run(digest(cookie), h.host);
  }
  private context(h: Http, app: App | undefined, email: string, cli: boolean) {
    return digest(JSON.stringify([h.host, scopeOf(app), email, cli, this.magic ? "workos" : "local"]));
  }
  send(h: Http, app: App | undefined, email: string, cli: boolean) {
    ensure(!app || !cli, "CLI login is available only on the console.", 403);
    const context = this.context(h, app, email, cli);
    this.store.limit("otp:ip:" + h.ip, 20, 15 * 60);
    this.store.limit("otp:email:" + email, 8, 15 * 60);
    this.store.limit("otp:send:" + context, 1, 45);
    this.store.limit("otp:global", 250, 15 * 60);
    const allowed = this.allowed(app, email);
    const pending = randomBytes(32).toString("hex");
    this.store.db
      .prepare("INSERT OR REPLACE INTO challenges(context,mac,attempts,expires) VALUES(?,?,0,?)")
      .run(context, pending, Date.now() + 10 * 60 * 1000);
    if (!allowed) return;
    // Preserve the response shape and timing for addresses outside the allowlist.
    const deliver = async () => {
      let code: string;
      let attempt: string | undefined;
      if (this.magic) ({ code, attempt } = await this.magic.issue(email));
      else {
        code = String(randomInt(0, 1000000)).padStart(6, "0");
        await this.mail!({ to: email, code, host: h.host, cli });
      }
      // Bind even provider-issued codes to the initiating hostname and login purpose.
      const mac = this.mac(context + ":" + code).toString("hex");
      this.store.db
        .prepare("UPDATE challenges SET mac=?,attempt=? WHERE context=? AND mac=?")
        .run(mac, attempt ?? null, context, pending);
    };
    const delivery = deliver()
      .catch((e) => {
        this.store.db.prepare("DELETE FROM challenges WHERE context=? AND mac=?").run(context, pending);
        this.store.audit("system", "mail.failed", h.host);
        console.error(
          "Code delivery failed for",
          h.host,
          e instanceof Problem ? e.message : "Check the email provider.",
        );
      })
      .finally(() => this.deliveries.delete(delivery));
    this.deliveries.add(delivery);
  }
  async verify(h: Http, app: App | undefined, email: string, code: string, cli: boolean) {
    ensure(!app || !cli, "Invalid login purpose.");
    this.store.limit("otp:verify:" + h.ip, 50, 15 * 60);
    const context = this.context(h, app, email, cli);
    const row = this.store.db
      .prepare(
        `UPDATE challenges SET attempts=attempts+1
      WHERE context=? AND attempts<5 AND expires>? RETURNING mac,attempt`,
      )
      .get(context, Date.now());
    const candidate = this.mac(context + ":" + code);
    const actual = row ? Buffer.from(String(row.mac), "hex") : Buffer.alloc(32);
    const valid = actual.length === candidate.length && timingSafeEqual(actual, candidate);
    ensure(
      valid && row && this.allowed(app, email),
      "The code is invalid or expired.",
      401,
      "invalid_code",
    );
    this.store.db.prepare("DELETE FROM challenges WHERE context=?").run(context);
    if (this.magic)
      await this.magic.authenticate(email, code, (row.attempt as string | undefined) ?? undefined);
    return this.account(email);
  }
  manager(h: Http): Principal {
    h.api();
    if (h.token !== undefined) {
      const token = this.store.verify(h.token);
      ensure(token, "Invalid, expired or revoked token.", 401, "invalid_token");
      return token;
    }
    const session = this.session(h);
    ensure(session?.email, "Sign in required.", 401, "login_required");
    return { owner: session.email, id: "session", name: "Console", app: null, role: "admin" };
  }
}
