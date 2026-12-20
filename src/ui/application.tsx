import { useEffect, useState } from "preact/hooks";
import {
  ArrowUpRight,
  ArrowRight,
  Box,
  Check,
  Code2,
  Database,
  Files,
  History,
  RotateCcw,
  Trash2,
} from "lucide-preact";
import { AccessLabel } from "./catalog.js";
import {
  AppMark,
  api,
  Busy,
  bytes,
  CopyButton,
  date,
  ErrorBox,
  Link,
  Snippet,
  Status,
  useLoad,
  useTask,
} from "./common.js";
import { Data, Logs, Storage, type TabProps } from "./resources.js";
import { Access, Domains, Lifecycle, Secrets } from "./access.js";

function Overview({ app, path, refresh }: TabProps) {
  const task = useTask();
  const latest = app.history[0];
  const manifest = app.manifest;
  const usage = app.usage.reduce((sum, row) => sum + row.requests, 0);
  const root = "/apps/" + app.slug;
  return (
    <>
      {!!app.expiresAt && (
        <section class="panel settings-box">
          <div class="row between wrap">
            <div>
              <h2>Preview</h2>
              <p>
                {app.expiresAt > Date.now() ? "Archives" : "Expired"} {date(app.expiresAt)}. Records and
                files are retained.
              </p>
            </div>
            {app.status === "active" || app.expiresAt <= Date.now() ? (
              <button
                disabled={task.pending}
                onClick={() => {
                  void task.run(async () => {
                    await api(path + "/lifecycle", { action: "claim" });
                    refresh();
                  });
                }}
              >
                {app.status === "active" ? "Keep permanently" : "Restore permanently"}
              </button>
            ) : (
              <Link href={root + "/settings"}>Restore in settings</Link>
            )}
          </div>
          {task.feedback}
        </section>
      )}
      <div class="metrics">
        {[
          { href: "/logs", icon: Code2, title: "Requests", value: usage, caption: "Last 30 days" },
          {
            href: "/database",
            icon: Database,
            title: "Records",
            value: app.stats.rows,
            caption: `${app.tables.length} ${app.tables.length === 1 ? "table" : "tables"}`,
          },
          {
            href: "/files",
            icon: Files,
            title: "Files",
            value: app.stats.files,
            caption: bytes(app.stats.fileBytes) + " stored",
          },
        ].map((item) => (
          <Link key={item.href} href={root + item.href} class="panel metric">
            <span>
              <item.icon />
              {item.title}
            </span>
            <strong>{item.value.toLocaleString()}</strong>
            <small>{item.caption}</small>
          </Link>
        ))}
      </div>
      <section class="panel settings-box">
        <div class="row between">
          <h2>Current deployment</h2>
          <Link href={root + "/deployments"} class="plain">
            History
            <ArrowRight />
          </Link>
        </div>
        <div class="kv">
          <span>Version</span>
          <div class="row">
            <code>{app.version}</code>
            <CopyButton text={app.version} />
          </div>
        </div>
        <div class="kv">
          <span>Deployed by</span>
          <span>{latest?.author}</span>
        </div>
        <div class="kv">
          <span>Deployed</span>
          <span>{date(latest.created)}</span>
        </div>
        <div class="kv">
          <span>Access</span>
          <Link href={root + "/access"}>
            <AccessLabel mode={app.policy.mode} />
          </Link>
        </div>
        <div class="kv">
          <span>App ID</span>
          <div class="row">
            <code>{app.id}</code>
            <CopyButton text={app.id} />
          </div>
        </div>
      </section>
      {app.source === app.version && (
        <div class="panel guide">
          <h2>Edit this app</h2>
          <p>
            With the <Link href="/guide">CLI installed</Link>, clone the editable source in a new folder.
          </p>
          <Snippet>{`pierkit clone ${app.slug}\ncd ${app.slug}\npierkit dev`}</Snippet>
        </div>
      )}
      <section class="panel settings-box">
        <h2>Backend</h2>
        {(["queries", "mutations", "actions"] as const).map((key) => (
          <div class="kv handlers" key={key}>
            <span>{key[0].toUpperCase() + key.slice(1)}</span>
            <div class="row wrap">
              {Object.keys(manifest[key]).length
                ? Object.keys(manifest[key]).map((name) => <code key={name}>{name}</code>)
                : "—"}
            </div>
          </div>
        ))}
        {Object.entries(manifest.endpoints).map(([name, def]) => (
          <div key={name} class="kv">
            <span>{name}</span>
            <code>
              {def.method} {def.path}
            </code>
          </div>
        ))}
      </section>
    </>
  );
}
function Deployments({ app, path, refresh }: TabProps) {
  const task = useTask();
  const [selected, set] = useState("");
  function rollback(version: string) {
    if (
      !confirm(
        "Deploy this version again? Current records, uploads, access rules and secrets will stay in place.",
      )
    )
      return;
    set(version);
    void task.run(async () => {
      await api(path + "/rollback", { version });
      refresh();
    }, "Version redeployed.");
  }
  return (
    <>
      <section class="panel">
        <div class="subhead">
          <h3>Deployment history</h3>
          <History size={18} />
        </div>
        {app.history.map((item) => (
          <div class="version" key={item.id}>
            <div>
              <div class="row wrap">
                <code>{item.id}</code>
                {app.version === item.id && (
                  <span class="role current">
                    <Check />
                    Current
                  </span>
                )}
              </div>
              <small>
                {date(item.created)} · {item.author} · {bytes(item.bytes)}
              </small>
            </div>
            {app.version !== item.id && app.status === "active" && (
              <button disabled={task.pending} onClick={() => rollback(item.id)}>
                <RotateCcw />
                {task.pending && selected === item.id ? "Deploying…" : "Roll back"}
              </button>
            )}
          </div>
        ))}
      </section>
      {task.feedback}
      <section class="panel guide">
        <h2>Saved source</h2>
        {app.source ? (
          <>
            <p>
              {app.source === app.version
                ? "The saved source matches the current version."
                : "The saved source belongs to an older version."}{" "}
              Secrets are excluded.
            </p>
            <Snippet>{`pierkit clone ${app.slug}${app.source === app.version ? "" : " --allow-stale"}`}</Snippet>
            <button
              class="danger"
              onClick={() => {
                if (confirm("Delete the saved source archive? This cannot be undone."))
                  void task.run(async () => {
                    await api(path + "/source", undefined, "DELETE");
                    refresh();
                  });
              }}
            >
              <Trash2 />
              Delete archive
            </button>
          </>
        ) : (
          <>
            <p>Save a private copy of your editable files on your next deploy.</p>
            <Snippet>{"pierkit deploy --save-source"}</Snippet>
          </>
        )}
      </section>
    </>
  );
}
const pages = { Overview, Deployments, Access, Database: Data, Files: Storage, Logs };
export function Application({
  slug,
  tab,
  cycle,
  refresh,
  customDomains,
}: {
  slug: string;
  tab: string;
  cycle: number;
  refresh: () => void;
  customDomains: boolean;
}) {
  const path = "apps/" + encodeURIComponent(slug);
  const { data: app, error } = useLoad<import("./common.js").Details>(path, cycle);
  useEffect(() => {
    document.querySelector(".tabs .selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab, !!app]);
  if (error) return <ErrorBox error={error} />;
  if (!app) return <Busy />;
  const props = { app, path, cycle, refresh };
  const labels = [...Object.keys(pages), "Settings"];
  const label = labels.find((k) => k.toLowerCase() === tab) ?? "Overview";
  const Page = pages[label as keyof typeof pages];
  return (
    <>
      <div class="detail-heading">
        <AppMark name={app.slug} />
        <div class="flexible">
          <div class="row wrap">
            <h1>{app.title}</h1>
            <Status value={app.status} />
          </div>
          <div class="row address">
            <span>{new URL(app.url).hostname}</span>
            <CopyButton text={app.url} title="Copy app URL" />
          </div>
        </div>
        {app.status === "active" && (
          <a class="button primary" href={app.url} target="_blank" rel="noopener noreferrer">
            Open app
            <ArrowUpRight />
          </a>
        )}
      </div>
      {app.status === "terminated" ? (
        <div class="panel guide">
          <Box />
          <h2>Application retired</h2>
          <p>This name is reserved. The application can no longer serve traffic.</p>
        </div>
      ) : (
        <>
          <nav class="tabs" aria-label="Application settings">
            {labels.map((name) => (
              <Link
                key={name}
                class={label === name ? "selected" : ""}
                aria-current={label === name ? "page" : undefined}
                href={"/apps/" + app.slug + (name === "Overview" ? "" : "/" + name.toLowerCase())}
              >
                {name}
              </Link>
            ))}
          </nav>
          {Page ? (
            <Page key={app.id + JSON.stringify(app.policy)} {...props} />
          ) : (
            <>
              <Secrets {...props} />
              {customDomains && <Domains {...props} />}
              <Lifecycle {...props} />
            </>
          )}
        </>
      )}
    </>
  );
}
