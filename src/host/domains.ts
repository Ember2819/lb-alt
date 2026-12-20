import { resolveTxt } from "node:dns/promises";
import { random } from "../runtime/crypto.js";
import { ensure, parse } from "../runtime/validation.js";
import type { App, Store } from "./store.js";
import { domain } from "./config.js";

type Alias = { host: string; app: string; proof: string; verified: number | null; created: number };
export class Domains {
  constructor(
    private store: Store,
    private txt = resolveTxt,
  ) {}
  private describe(row: Alias, app: App) {
    return {
      ...row,
      status: row.verified ? "active" : "pending_dns",
      records: [
        { type: "CNAME", name: row.host, value: app.slug + "." + this.store.config.domain },
        { type: "TXT", name: "_pierkit." + row.host, value: row.proof },
      ],
    };
  }
  list(app: App) {
    return (
      this.store.db.prepare("SELECT * FROM domains WHERE app=? ORDER BY created").all(app.id) as Alias[]
    ).map((r) => this.describe(r, app));
  }
  async manage(app: App, verb: string, raw: string) {
    ensure(this.store.config.customDomains, "Custom domains are disabled.", 403);
    const host = parse(domain, raw);
    ensure(
      host !== this.store.config.domain && !host.endsWith("." + this.store.config.domain),
      "Choose a host outside the installation domain.",
    );
    if (verb === "POST") {
      ensure(app.status === "active", "App must be active.", 409);
      ensure(this.list(app).length < 20, "Maximum 20 aliases per app.");
      const changes = this.store.db
        .prepare("INSERT OR IGNORE INTO domains VALUES(?,?,?,NULL,?)")
        .run(host, app.id, "pierkit-verification=" + random(24), Date.now()).changes;
      ensure(changes, "Hostname is already attached.", 409);
    }
    const alias = this.store.db
      .prepare("SELECT * FROM domains WHERE host=? AND app=?")
      .get(host, app.id) as Alias | undefined;
    ensure(alias, "Unknown domain.", 404);
    if (verb === "DELETE") {
      this.store.db.prepare("DELETE FROM domains WHERE host=?").run(host);
      this.store.db.prepare("DELETE FROM sessions WHERE host=?").run(host);
      return { removed: true };
    }
    if (verb === "PUT" && !alias.verified) {
      const records = await this.txt("_pierkit." + host).catch(() => []);
      if (records.some((r) => r.join("") === alias.proof)) {
        alias.verified = Date.now();
        const changes = this.store.db
          .prepare("UPDATE domains SET verified=? WHERE host=? AND proof=?")
          .run(alias.verified, host, alias.proof).changes;
        ensure(changes, "Domain changed. Retry verification.", 409);
      }
    }
    return this.describe(alias, app);
  }
}
