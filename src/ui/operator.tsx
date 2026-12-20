import { useState } from "preact/hooks";
import { Check, Clock3, History, KeyRound, Plus, Shield, TriangleAlert, Trash2 } from "lucide-preact";
import {
  api,
  Busy,
  CopyButton,
  date,
  Empty,
  ErrorBox,
  Modal,
  Snippet,
  Title,
  useLoad,
  useTask,
  type HostedApp,
  type ServerInfo,
} from "./common.js";
import { Connection } from "./catalog.js";

type Token = {
  name: string;
  id: string;
  role: string;
  slug: string | null;
  owner: string;
  created: number;
  expires: number;
  used: number | null;
};
function CreateToken({
  apps,
  close,
  refresh,
}: {
  apps: HostedApp[];
  close: () => void;
  refresh: () => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("builder");
  const [app, setApp] = useState("");
  const [days, setDays] = useState(90);
  const [token, setToken] = useState("");
  const scoped = role === "app" || role === "viewer" || role === "tools";
  const task = useTask();
  const create = async () => {
    const result = await api<{ token: string }>("tokens", {
      name,
      role,
      app: scoped ? app : undefined,
      days,
    });
    setToken(result.token);
    refresh();
  };
  return (
    <Modal title={token ? "Save your token" : "Create token"} close={close}>
      {token ? (
        <div class="form">
          <p>Copy this token now. You won’t be able to view it again.</p>
          <div class="token-secret">
            <code>{token}</code>
            <CopyButton text={token} title="Copy token" />
          </div>
          <p>
            Put it in <code>PIERKIT_TOKEN</code> in your agent’s secret store. Set the server address
            separately.
          </p>
          <Snippet>{`export PIERKIT_URL=${location.origin}`}</Snippet>
          <p>
            For an MCP client, use the installed Pierkit CLI with this server entry. Pass the URL and
            token through the client’s environment.
          </p>
          <Snippet>{JSON.stringify({ command: "pierkit", args: ["mcp"] })}</Snippet>
          <div class="actions">
            <button class="primary" onClick={close}>
              <Check />
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          class="form"
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(create);
          }}
        >
          <label>
            Token name
            <input
              required
              autoFocus
              placeholder="Workspace agent"
              value={name}
              maxLength={70}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <label>
            Permissions
            <select value={role} onChange={(e) => setRole(e.currentTarget.value)}>
              <option value="builder">Builder · create and manage its own apps</option>
              <option value="app">App · update one existing app</option>
              <option value="viewer">Read only · inspect one app and its data</option>
              <option value="tools">Tools only · run one app’s published tools</option>
              <option value="admin">Administrator · full access</option>
            </select>
          </label>
          {scoped && (
            <label>
              Application
              <select
                aria-label="Application"
                required
                value={app}
                onChange={(e) => setApp(e.currentTarget.value)}
              >
                <option value="">Select app</option>
                {apps
                  .filter((a) => a.status === "active")
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.slug}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <div class="note row">
            <TriangleAlert />
            {role === "admin"
              ? "Can control every app and create new credentials. Reserve this for trusted operators."
              : role === "tools"
                ? "Runs published tools as your account, including tools that can write data. Cannot deploy or inspect the database."
                : role === "viewer"
                  ? "Can read and export records, files, logs and access settings. Cannot deploy or change data."
                  : "Deploy access includes the app’s data and the ability to run code that reads its secrets."}
          </div>
          <label>
            Expires in
            <select value={days} onChange={(e) => setDays(Number(e.currentTarget.value))}>
              {[1, 7, 30, 90, 180, 365].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? "day" : "days"}
                </option>
              ))}
            </select>
          </label>
          {task.feedback}
          <div class="actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button class="primary" disabled={task.pending}>
              Create token
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
export function Tokens({
  apps,
  cycle,
  refresh,
}: {
  apps: HostedApp[];
  cycle: number;
  refresh: () => void;
}) {
  const { data, error } = useLoad<Token[]>("tokens", cycle);
  const [creating, setCreate] = useState(false);
  const task = useTask();
  return (
    <>
      <Title heading="Agent tokens" description="Give agents and CI jobs only the access they need.">
        <button class="primary" onClick={() => setCreate(true)}>
          <Plus />
          Create token
        </button>
      </Title>
      <ErrorBox error={error} />
      {task.feedback}
      <div class="panel scroll">
        {!data && !error ? (
          <Busy />
        ) : !data?.length ? (
          <Empty
            icon={KeyRound}
            title="No tokens yet"
            description="Create a builder token to let an agent deploy its own applications."
          />
        ) : (
          <table>
            <thead>
              <tr>
                <th>Token</th>
                <th>Permissions</th>
                <th>Last used</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((t) => (
                <tr key={t.id}>
                  <td>
                    <b>{t.name}</b>
                    <small>{t.owner}</small>
                  </td>
                  <td>
                    <span class="role">{t.role === "viewer" ? "Read only" : t.role}</span>
                    {t.slug && <small>{t.slug}</small>}
                  </td>
                  <td>{t.used ? date(t.used) : "Never"}</td>
                  <td>{date(t.expires)}</td>
                  <td>
                    <button
                      class="ghost danger"
                      title="Revoke token"
                      disabled={task.pending}
                      onClick={() => {
                        if (confirm(`Revoke “${t.name}”? Agents using this token will lose access.`))
                          void task.run(async () => {
                            await api("tokens/" + t.id, undefined, "DELETE");
                            refresh();
                          }, "Token revoked.");
                      }}
                    >
                      <Trash2 />
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div class="notice">
        <Shield />
        <p>
          Tokens issued by <code>pierkit login</code> appear here too. Revoking a token stops future API
          calls. Its deployed apps stay online.
        </p>
      </div>
      {creating && <CreateToken apps={apps} refresh={refresh} close={() => setCreate(false)} />}
    </>
  );
}
type Event = { id: number; actor: string; at: number; action: string; target: string };
export function Activity({ cycle }: { cycle: number }) {
  const { data, error } = useLoad<Event[]>("audit", cycle);
  return (
    <>
      <Title heading="Activity" description="Recent sign-ins and changes across your server." />
      {error ? (
        <ErrorBox error={error} />
      ) : !data ? (
        <Busy />
      ) : (
        <div class="panel scroll">
          {data.length ? (
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Target</th>
                  <th>Actor</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <span class="role">{item.action}</span>
                    </td>
                    <td>{item.target}</td>
                    <td>{item.actor}</td>
                    <td>{date(item.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty
              icon={History}
              title="No events yet"
              description="New deployments and access changes will appear here."
            />
          )}
        </div>
      )}
    </>
  );
}
export function Server({ server }: { server: ServerInfo }) {
  const { resources } = server;
  return (
    <>
      <Title heading="Server settings" description="These values come from your host configuration." />
      <Connection server={server} />
      {resources && (
        <section class="panel settings-box">
          <h2>Automatic resource allocation</h2>
          <p>
            {resources.pressure
              ? "Memory is low. Running calls can finish, and idle workers are released immediately."
              : "Apps start a worker on demand. Sleeping apps keep their data and wake on the next backend call."}
          </p>
          <div class="kv">
            <span>Available to Pierkit</span>
            <span>
              {resources.memoryMiB} MiB · {Number(resources.cpu.toFixed(2))} CPU
            </span>
          </div>
          <div class="kv">
            <span>Worker limit</span>
            <span>{resources.limit}</span>
          </div>
          <div class="kv">
            <span>Workers</span>
            <span>
              {resources.busy} busy · {resources.warm} idle · {resources.queued} waiting
            </span>
          </div>
          <div class="kv">
            <span>Release idle workers</span>
            <span>{resources.idleSeconds ? `After ${resources.idleSeconds}s` : "Immediately"}</span>
          </div>
        </section>
      )}
      <section class="panel settings-box">
        <h2>Runtime</h2>
        <div class="kv">
          <span>Authentication</span>
          <span>
            {server.emailProvider}
            {server.google ? " and Google" : ""}
          </span>
        </div>
        <div class="kv">
          <span>Outbound HTTPS</span>
          <span>{server.network ? "Public addresses" : "Disabled"}</span>
        </div>
        <div class="kv">
          <span>Maximum apps</span>
          <span>{server.maxApps}</span>
        </div>
        <div class="kv">
          <span>SQLite limit per app</span>
          <span>{server.databaseMiB} MiB</span>
        </div>
        <div class="kv">
          <span>Versions retained per app</span>
          <span>{server.history}</span>
        </div>
      </section>
      <div class="notice">
        <Clock3 />
        <p>
          Run <code>./pierkit backup</code> on the server before upgrades. Store a copy off the machine.
        </p>
      </div>
    </>
  );
}
