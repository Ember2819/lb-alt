import { createRemoteJWKSet, jwtVerify } from "jose";
import { digest, random } from "../runtime/crypto.js";
import { ensure, parse } from "../runtime/validation.js";
import { email } from "./config.js";
import { localPath, type Http } from "./http.js";
import type { Store } from "./store.js";

const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
type Flow = {
  origin: string;
  scope: string;
  proof: string;
  returnTo: string;
  nonce: string;
  verifier: string;
};
export class Google {
  private callback: string;
  constructor(
    private store: Store,
    consoleUrl: string,
  ) {
    this.callback = consoleUrl + "/_pk/google/callback";
  }
  private save(id: string, data: unknown, seconds: number) {
    this.store.db
      .prepare("INSERT INTO handoffs VALUES(?,?,?)")
      .run(digest(id), JSON.stringify(data), Date.now() + 1000 * seconds);
  }
  private take<T>(id: string): T {
    const row = this.store.db
      .prepare("DELETE FROM handoffs WHERE id=? AND expires>? RETURNING data")
      .get(digest(id), Date.now());
    ensure(row, "Login expired. Start again.", 401);
    return JSON.parse(String(row.data)) as T;
  }
  start(h: Http, scope: string) {
    const cfg = this.store.config.google;
    ensure(cfg, "Google sign-in is not enabled.", 404);
    this.store.limit("oauth:" + h.ip, 20, 600);
    const state = random(),
      proof = random(),
      nonce = random(),
      verifier = random(48);
    h.setCookie(proof, 600, "-flow");
    this.save(
      "start:" + state,
      {
        origin: h.origin,
        scope,
        proof: digest(proof),
        returnTo: localPath(h.search.get("return")),
        nonce,
        verifier,
      },
      600,
    );
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: this.callback,
      response_type: "code",
      scope: "openid email",
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: Buffer.from(digest(verifier), "hex").toString("base64url"),
    });
    h.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + params);
  }
  async callbackFor(h: Http) {
    const cfg = this.store.config.google;
    ensure(cfg && h.search.has("code"), "Login cancelled or unavailable.", 401);
    const flow = this.take<Flow>("start:" + h.search.get("state"));
    const result = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code: h.search.get("code")!,
        redirect_uri: this.callback,
        grant_type: "authorization_code",
        code_verifier: flow.verifier,
      }),
    });
    ensure(result.ok, "Google rejected this login.", 401);
    const tokens = (await result.json()) as { id_token: string };
    const { payload } = await jwtVerify(tokens.id_token, keys, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: cfg.clientId,
      requiredClaims: ["exp", "sub", "iat", "nonce", "email"],
      algorithms: ["RS256"],
    });
    ensure(
      payload.nonce === flow.nonce && payload.email_verified === true,
      "Verified email required.",
      403,
    );
    // Google is authoritative for Gmail and Workspace. Third-party addresses must use email OTP.
    const address = parse(email, payload.email);
    ensure(
      address.endsWith("@gmail.com") ||
        (typeof payload.hd === "string" && address.endsWith("@" + payload.hd)),
      "Use an email code for this address.",
      403,
    );
    const ticket = random();
    this.save(
      "finish:" + ticket,
      { origin: flow.origin, scope: flow.scope, returnTo: flow.returnTo, proof: flow.proof, address },
      60,
    );
    h.redirect(flow.origin + "/_pk/google/finish?ticket=" + ticket);
  }
  finish(h: Http, scope: string) {
    const flow = this.take<Flow & { address: string }>("finish:" + h.search.get("ticket"));
    ensure(
      flow.origin === h.origin && flow.scope === scope && flow.proof === digest(h.cookie("-flow") || ""),
      "Login must finish in the original browser.",
      403,
    );
    h.setCookie("", 0, "-flow");
    return flow;
  }
}
