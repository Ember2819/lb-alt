import { useState } from "preact/hooks";
import { Check, LockKeyhole, Plus, Trash2, ShieldAlert, ArrowUpRight } from "lucide-preact";
import { AccessFields } from "./catalog.js";
import { Busy, CopyButton, date, ErrorBox, api, useLoad, useTask } from "./common.js";
import type { TabProps } from "./resources.js";

type Member = { email: string; decision: string; lastSeen: number | null };
export function Access({ app, path, cycle, refresh }: TabProps) {
  const [policy, set] = useState(app.policy);
  const task = useTask();
  const { data, error } = useLoad<Member[]>(path + "/users", cycle);
  const update = (email: string, action: string) => {
    if (
      ["deny", "remove"].includes(action) &&
      !confirm(`${action === "deny" ? "Block sign-ins for" : "Remove"} ${email}?`)
    )
      return;
    void task.run(async () => {
      await api(path + "/users", { email, action });
      refresh();
    }, "Updated user access.");
  };
  return (
    <>
      <section class="panel settings-box">
        <h2>App access</h2>
        {app.manifest.requireSignIn && <p>The backend requires a verified account.</p>}
        <form
          class="form"
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(async () => {
              await api(path + "/access", { policy });
              refresh();
            }, "Saved. Existing sessions were signed out.");
          }}
        >
          <AccessFields value={policy} set={set} accountOnly={app.manifest.requireSignIn} />
          <div class="row wrap">
            <button class="primary" disabled={task.pending}>
              <Check />
              Save access
            </button>
            <small>Saving signs out existing sessions.</small>
          </div>
        </form>
      </section>
      {task.feedback}
      <ErrorBox error={error} />
      <section class="panel">
        <div class="subhead">
          <h3>Users and access requests</h3>
        </div>
        {!data ? (
          <Busy />
        ) : !data.length ? (
          <p class="pad">No users have signed in or requested access.</p>
        ) : (
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Last login</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.map((member) => (
                  <tr key={member.email}>
                    <td>{member.email}</td>
                    <td>
                      <span class="role">
                        {member.decision === "seen" ? "Verified" : member.decision}
                      </span>
                    </td>
                    <td>{member.lastSeen ? date(member.lastSeen) : "Never"}</td>
                    <td>
                      <select
                        value=""
                        aria-label={"Action for " + member.email}
                        disabled={task.pending}
                        onChange={(e) => {
                          const action = e.currentTarget.value;
                          e.currentTarget.value = "";
                          if (action) update(member.email, action);
                        }}
                      >
                        <option value="">Manage…</option>
                        <option value="approve">Approve</option>
                        <option value="revoke">Sign out</option>
                        <option value="deny">Deny sign-in</option>
                        <option value="remove">Remove override</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p class="count">
        Requests are unverified. Approval still requires a sign-in code. Denial overrides allowed
        domains. Removing an override restores the app’s default rules.
      </p>
    </>
  );
}

export function Secrets({ app, path, refresh }: TabProps) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const task = useTask();
  const save = async () => {
    await api(path + "/env", { set: { [key]: value } });
    setValue("");
    setKey("");
    refresh();
  };
  return (
    <section class="panel settings-box">
      <h2>Server secrets</h2>
      <p>
        Read values through <code>ctx.env</code>. Saved values are hidden.
      </p>
      {!!app.env.length && (
        <div class="secret-list">
          {app.env.map((key) => (
            <div class="kv" key={key}>
              <code>{key}</code>
              <div class="row">
                <button
                  class="ghost"
                  onClick={() => {
                    setKey(key);
                    setValue("");
                  }}
                >
                  Replace
                </button>
                <button
                  class="ghost danger icon"
                  disabled={task.pending}
                  title={"Remove " + key}
                  onClick={() => {
                    if (confirm("Delete " + key + "?"))
                      void task.run(async () => {
                        await api(path + "/env", { unset: [key] });
                        refresh();
                      });
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <form
        class="row wrap secrets"
        onSubmit={(e) => {
          e.preventDefault();
          if (!app.env.includes(key) || confirm("Replace the saved value for " + key + "?"))
            void task.run(save, "Secret saved.");
        }}
      >
        <input
          required
          value={key}
          pattern="[A-Z][A-Z0-9_]{0,63}"
          placeholder="API_KEY"
          aria-label="Secret name"
          onInput={(e) => setKey(e.currentTarget.value.toUpperCase())}
        />
        <input
          value={value}
          required
          type="password"
          autoComplete="new-password"
          placeholder="Value"
          aria-label="Secret value"
          onInput={(e) => setValue(e.currentTarget.value)}
        />
        <button class="primary" disabled={task.pending}>
          <LockKeyhole />
          Save secret
        </button>
      </form>
      {task.feedback}
    </section>
  );
}
export function Domains({ app, path, refresh }: TabProps) {
  const task = useTask();
  const [host, setHost] = useState("");
  const act = (host: string, method: string) =>
    void task.run(async () => {
      await api(path + "/domains/" + encodeURIComponent(host), {}, method);
      setHost("");
      refresh();
    });
  return (
    <section class="panel settings-box">
      <h2>Domains</h2>
      <div class="kv">
        <a href={app.url} target="_blank" rel="noreferrer">
          {new URL(app.url).host} <ArrowUpRight size={14} />
        </a>
        <small>Default</small>
      </div>
      {app.domains.map((d) => (
        <div class="alias" key={d.host}>
          <div class="kv">
            <b>{d.host}</b>
            <div class="row">
              <small>{d.status === "active" ? "Verified" : "Pending DNS"}</small>
              <button
                class="ghost icon danger"
                title="Remove domain"
                onClick={() => {
                  if (confirm("Detach " + d.host + "?")) act(d.host, "DELETE");
                }}
              >
                <Trash2 />
              </button>
            </div>
          </div>
          {d.status !== "active" && (
            <>
              <p>
                Create both records at your DNS provider. The certificate is requested on first visit.
              </p>
              {d.records.map((r) => (
                <div class="record" key={r.type}>
                  <b>
                    {r.type} · {r.name}
                  </b>
                  <div class="row">
                    <code>{r.value}</code>
                    <CopyButton text={r.value} />
                  </div>
                </div>
              ))}
              <button onClick={() => act(d.host, "PUT")} disabled={task.pending}>
                Check DNS
              </button>
            </>
          )}
        </div>
      ))}
      <form
        class="row wrap secrets"
        onSubmit={(e) => {
          e.preventDefault();
          act(host, "POST");
        }}
      >
        <input
          required
          value={host}
          placeholder="tools.example.org"
          aria-label="Custom hostname"
          onInput={(e) => setHost(e.currentTarget.value.trim())}
        />
        <button disabled={task.pending}>
          <Plus />
          Add domain
        </button>
      </form>
      {task.feedback}
    </section>
  );
}
export function Lifecycle({ app, path, refresh }: TabProps) {
  const task = useTask();
  const archived = app.status === "archived";
  const change = (action: string) => {
    if (
      action === "terminate" &&
      prompt(`Permanently retire this app? Its data will be retained. Enter ${app.slug} to confirm.`) !==
        app.slug
    )
      return;
    if (action === "archive" && !confirm("Take the app offline and sign out all users?")) return;
    void task.run(async () => {
      await api(path + "/lifecycle", { action });
      refresh();
    });
  };
  return (
    <section class="panel settings-box">
      <h2>Availability</h2>
      <p>
        Archived apps keep their data and can be restored. Termination is permanent and reserves the
        name.
      </p>
      <div class="row wrap life-actions">
        <button disabled={task.pending} onClick={() => change(archived ? "restore" : "archive")}>
          {archived
            ? app.expiresAt && app.expiresAt <= Date.now()
              ? "Restore permanently"
              : "Restore app"
            : "Archive app"}
        </button>
        <button class="danger" disabled={task.pending} onClick={() => change("terminate")}>
          <ShieldAlert />
          Terminate
        </button>
      </div>
      {task.feedback}
    </section>
  );
}
