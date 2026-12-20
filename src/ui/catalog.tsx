import { useState } from "preact/hooks";
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  Check,
  CircleDashed,
  CircleUserRound,
  ClipboardList,
  Code2,
  Globe,
  Inbox,
  KeyRound,
  PanelsTopLeft,
  LockKeyhole,
  MessageSquareText,
  Plus,
  Rocket,
  Search,
  ShieldCheck,
  Users,
} from "lucide-preact";
import type { Policy } from "../host/config.js";
import {
  api,
  AppMark,
  CopyButton,
  date,
  Empty,
  go,
  Link,
  Modal,
  Snippet,
  Status,
  Title,
  useTask,
  type HostedApp,
  type Icon,
  type ServerInfo,
} from "./common.js";
const choices = [
  { id: "board", name: "Team inbox", icon: Inbox, desc: "Triage requests together" },
  { id: "todo", name: "My list", icon: ClipboardList, desc: "Private tasks per user" },
  { id: "guestbook", name: "Guestbook", icon: MessageSquareText, desc: "A shared message feed" },
  { id: "dashboard", name: "Daymark", icon: PanelsTopLeft, desc: "Project dashboard and planner" },
  { id: "blank", name: "Blank app", icon: Code2, desc: "Minimal client and API" },
];
const modes: { id: Policy["mode"]; label: string; icon: Icon; help: string }[] = [
  {
    id: "private",
    label: "Private",
    icon: LockKeyhole,
    help: "Only people on the allowlist can sign in.",
  },
  {
    id: "signed",
    label: "Verified email",
    icon: Users,
    help: "Anyone with a verified email can sign in.",
  },
  {
    id: "public",
    label: "Public",
    icon: Globe,
    help: "Anyone with the link can use the app as a guest.",
  },
];
export function AccessLabel({ mode }: { mode: string }) {
  const option = modes.find((o) => o.id === mode) ?? modes[0];
  return (
    <span class="access-label">
      <option.icon />
      {option.label}
    </span>
  );
}
export function AccessFields({
  value,
  set,
  accountOnly = false,
}: {
  value: Policy;
  set: (next: Policy) => void;
  accountOnly?: boolean;
}) {
  const [text, setText] = useState(value.allow.join(", "));
  return (
    <>
      <label>
        Who can use this app?
        <select
          value={value.mode}
          onChange={(e) => set({ ...value, mode: e.currentTarget.value as Policy["mode"] })}
        >
          {modes
            .filter((m) => !accountOnly || m.id !== "public")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
        </select>
        <small>{modes.find((m) => m.id === value.mode)?.help}</small>
      </label>
      {value.mode === "private" && (
        <label>
          Allowed emails and domains
          <textarea
            rows={2}
            required
            placeholder="you@example.com, @example.org"
            value={text}
            onInput={(e) => {
              const input = e.currentTarget.value;
              setText(input);
              set({ ...value, allow: input.split(/[,\s]+/).filter(Boolean) });
            }}
          />
          <small>Separate addresses with commas. Use @example.org for a whole domain.</small>
        </label>
      )}
      {value.mode !== "private" && (
        <p class="note">
          The email allowlist will no longer restrict access. Denied accounts stay blocked from signing
          in.
        </p>
      )}
    </>
  );
}
export function NewApp({
  server,
  close,
  onCreate,
}: {
  server: ServerInfo;
  close: () => void;
  onCreate: (app: HostedApp) => void;
}) {
  const [name, setName] = useState("");
  const [template, choose] = useState("board");
  const accountOnly = template === "board" || template === "dashboard";
  const [hours, setHours] = useState(0);
  const [policy, setPolicy] = useState<Policy>({ mode: "private", allow: [server.actor.owner] });
  const { run, pending, feedback } = useTask();
  async function submit() {
    const result = await api<HostedApp>("starter", {
      name,
      template,
      policy,
      expiresIn: hours || undefined,
    });
    onCreate(result);
    go("/apps/" + result.slug);
    close();
  }
  return (
    <Modal title="New application" close={close}>
      <form
        class="form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(submit);
        }}
      >
        <label>
          Subdomain
          <div class="input-group">
            <input
              required
              autoFocus
              aria-label="Subdomain"
              placeholder="team-tools"
              maxLength={48}
              value={name}
              onInput={(e) => setName(e.currentTarget.value.toLowerCase())}
            />
            <span>.{server.domain}</span>
          </div>
        </label>
        <fieldset>
          <legend>Starter</legend>
          <div class="template-grid">
            {choices.map((c) => (
              <button
                key={c.id}
                type="button"
                class={"template " + (template === c.id ? "selected" : "")}
                aria-pressed={template === c.id}
                onClick={() => {
                  choose(c.id);
                  if ((c.id === "board" || c.id === "dashboard") && policy.mode === "public")
                    setPolicy({ mode: "private", allow: [server.actor.owner] });
                }}
              >
                <c.icon />
                <span>
                  <b>{c.name}</b>
                  <small>{c.desc}</small>
                </span>
                {template === c.id && <Check size={13} />}
              </button>
            ))}
          </div>
        </fieldset>
        <AccessFields
          key={accountOnly ? "private" : "all"}
          value={policy}
          set={setPolicy}
          accountOnly={accountOnly}
        />
        <label>
          Availability
          <select value={hours} onChange={(e) => setHours(Number(e.currentTarget.value))}>
            <option value={0}>Keep online</option>
            <option value={1}>Preview for 1 hour</option>
            <option value={24}>Preview for 24 hours</option>
            <option value={168}>Preview for 7 days</option>
          </select>
          {hours > 0 && (
            <small>Previews archive automatically. Keep one permanently from its overview.</small>
          )}
        </label>
        {feedback}
        <div class="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button class="primary" disabled={pending || !name}>
            <Rocket />
            {pending ? "Deploying…" : "Deploy app"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function NetworkArt() {
  return (
    <div class="route-art" aria-hidden="true">
      <svg viewBox="0 0 360 212" fill="none">
        <path class="grid" d="M24 6V202M-4 55H344M-4 156H344M101 6V202" stroke-dasharray="2 6" />
        <path
          class="wire"
          d="M-18 106H166 M162 106C215 106 190 36 239 36H352 M162 106H390 M162 106C215 106 190 176 239 176H352"
        />
        <g class="node">
          <circle cx="24" cy="106" r="4" />
          <circle cx="191" cy="106" r="4" />
          <circle cx="202" cy="71" r="4" />
          <circle cx="202" cy="141" r="4" />
        </g>
      </svg>
      <div class="art-hub">
        <img src="/_pk/ui/icon.svg" alt="" />
      </div>
      {[Inbox, ClipboardList, MessageSquareText].map((Icon, i) => (
        <div key={i} class={"art-app a" + i}>
          <Icon size={21} />
        </div>
      ))}
    </div>
  );
}
export function Catalog({ apps, create }: { apps: HostedApp[]; create: () => void }) {
  const [filter, set] = useState("");
  const [state, show] = useState("active");
  const visible = apps.filter(
    (a) =>
      a.status === state && (a.slug + " " + a.title).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <>
      <Title heading="Applications" description="Manage deployments, data and access for your team.">
        <button class="primary" onClick={create}>
          <Plus />
          New app
        </button>
      </Title>
      {!apps.length ? (
        <div class="welcome">
          <div class="art-panel">
            <NetworkArt />
            <div class="hero-copy">
              <div class="eyebrow">
                <i />
                Server ready
              </div>
              <h2>Deploy your first app</h2>
              <p>
                Start with a working template. Each app gets a subdomain, a database and email sign-in.
              </p>
              <div class="row wrap">
                <button onClick={create}>
                  Choose a starter
                  <ArrowRight />
                </button>
                <Link class="plain" href="/guide">
                  Use the CLI
                </Link>
              </div>
            </div>
          </div>
          <h3 class="section-heading">Set up your workspace</h3>
          <div class="guide-grid">
            <Link href="/tokens" class="panel guide-link">
              <KeyRound />
              <div>
                <b>Connect an agent</b>
                <p>Give a builder permission to deploy and update its own apps.</p>
              </div>
              <ArrowRight />
            </Link>
            <Link href="/server" class="panel guide-link">
              <ShieldCheck />
              <div>
                <b>Review your server</b>
                <p>Check the domain, authentication and runtime settings.</p>
              </div>
              <ArrowRight />
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div class="toolbar">
            <div class="search">
              <Search />
              <input
                type="search"
                aria-label="Search applications"
                placeholder="Search applications…"
                value={filter}
                onInput={(e) => set(e.currentTarget.value)}
              />
            </div>
            <select
              aria-label="Filter by status"
              value={state}
              onChange={(e) => show(e.currentTarget.value)}
            >
              <option value="active">Live apps</option>
              <option value="archived">Archived</option>
              <option value="terminated">Terminated</option>
            </select>
          </div>
          <div class="panel directory">
            {visible.length ? (
              <>
                <div class="app-row col-head">
                  <span>Application</span>
                  <span>Access</span>
                  <span>Last updated</span>
                  <span>Status</span>
                  <span />
                </div>
                {visible.map((app) => (
                  <div key={app.id} class="app-row entry">
                    <Link class="app-name" href={"/apps/" + app.slug}>
                      <AppMark name={app.slug} />
                      <span>
                        <b>{app.title}</b>
                        <small>{new URL(app.url).hostname}</small>
                      </span>
                    </Link>
                    <AccessLabel mode={app.policy.mode} />
                    <span class="when">{date(app.updated)}</span>
                    <Status value={app.status === "active" && app.expiresAt ? "preview" : app.status} />
                    {app.status === "active" ? (
                      <a
                        class="button ghost icon"
                        target="_blank"
                        rel="noopener noreferrer"
                        title={"Open " + app.slug}
                        href={app.url}
                      >
                        <ArrowUpRight />
                      </a>
                    ) : (
                      <span />
                    )}
                  </div>
                ))}
              </>
            ) : (
              <Empty
                icon={Box}
                title="No applications found"
                description="Change your search or the status filter."
              />
            )}
          </div>
          <p class="count">
            {visible.length} {visible.length === 1 ? "application" : "applications"}
          </p>
        </>
      )}
    </>
  );
}

export function Guide() {
  const server = location.origin;
  return (
    <>
      <Title heading="Quick start" description="From a project folder to a live app." />
      <section class="panel guide">
        <h2>Build with an agent</h2>
        <p>
          Create a <Link href="/tokens">builder token</Link> and set <code>PIERKIT_TOKEN</code> in the
          agent’s secret store. Send the agent these instructions.
        </p>
        <Snippet>{`Read ${server}/agents.md and use Pierkit to build the app.\nUse ${server} as PIERKIT_URL.\nKeep the app private, check it and return the deployed URL.`}</Snippet>
      </section>
      <section class="panel guide">
        <h2>Build from the terminal</h2>
        <p>
          Use Node.js 24.16+ and npm. Install the CLI from this server, then sign in with an
          administrator email.
        </p>
        <Snippet>{`npm install --global --ignore-scripts ${server}/pierkit.tgz\npierkit login ${server}`}</Snippet>
        <h3>Connect an MCP client</h3>
        <p>
          Set the URL and token in your client’s environment, then add this stdio server. Use a
          tools-only token to run one app’s published operations. For local builds, add{" "}
          <code>--project</code> and the trusted project’s absolute path to the arguments.
        </p>
        <Snippet>
          {JSON.stringify({ mcpServers: { pierkit: { command: "pierkit", args: ["mcp"] } } }, null, 2)}
        </Snippet>
        <h3>Create an app</h3>
        <p>
          Use <code>--template dashboard</code> for Daymark and its Material 3 components. Other options
          include <code>board</code>, <code>todo</code>, <code>guestbook</code> or <code>blank</code>.
        </p>
        <Snippet>{"pierkit new my-app\ncd my-app\npierkit dev"}</Snippet>
        <h3>Check and deploy</h3>
        <p>
          In another terminal, run these commands in the app folder. The first deploy is private to your
          account.
        </p>
        <Snippet>{"pierkit check\npierkit deploy\npierkit inspect"}</Snippet>
        <p>
          Read the{" "}
          <a href="/sdk.md" target="_blank" rel="noreferrer">
            SDK guide
          </a>{" "}
          or run <code>pierkit docs</code> offline. Use <code>pierkit --help</code> for the full command
          list.
        </p>
      </section>
    </>
  );
}
export function Actor({ server }: { server: ServerInfo }) {
  return (
    <div class="actor">
      <CircleUserRound />
      <div>
        <b>Administrator</b>
        <small title={server.actor.owner}>{server.actor.owner}</small>
      </div>
    </div>
  );
}
export function Connection({ server }: { server: ServerInfo }) {
  return (
    <section class="panel settings-box">
      <h2>Connection</h2>
      <div class="kv">
        <span>App domain</span>
        <code>*.{server.domain}</code>
      </div>
      <div class="kv">
        <span>Console</span>
        <div class="row">
          <code>{location.host}</code>
          <CopyButton text={location.origin} />
        </div>
      </div>
      <div class="kv">
        <span>Agent instructions</span>
        <a href="/agents.md" target="_blank" rel="noreferrer">
          agents.md <ArrowUpRight size={14} />
        </a>
      </div>
      <div class="kv">
        <span>TLS</span>
        <span>
          {server.tls === "internal"
            ? "Internal CA"
            : server.tls === "external"
              ? "External proxy"
              : "Automatic HTTPS"}
        </span>
      </div>
      <div class="kv">
        <span>Custom domains</span>
        {server.customDomains ? "Enabled" : "Disabled"}
      </div>
    </section>
  );
}
export function LoadingIcon() {
  return <CircleDashed class="spin" />;
}
