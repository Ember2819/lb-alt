import { useState } from "preact/hooks";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Database,
  Files,
  ScrollText,
  Trash2,
} from "lucide-preact";
import type { StoredFile, Value } from "../sdk/protocol.js";
import {
  Busy,
  bytes,
  CopyButton,
  date,
  Empty,
  endpoint,
  ErrorBox,
  api,
  useLoad,
  useTask,
  type Details,
} from "./common.js";

export type TabProps = { app: Details; path: string; refresh: () => void; cycle: number };
const pageSize = 25;
function Pages({
  offset,
  set,
  more,
  size = pageSize,
}: {
  offset: number;
  set: (offset: number) => void;
  more: boolean;
  size?: number;
}) {
  return (
    <div class="pagination">
      <span>Page {Math.floor(offset / size) + 1}</span>
      <button disabled={!offset} onClick={() => set(Math.max(0, offset - size))}>
        <ArrowLeft />
        Previous
      </button>
      <button disabled={!more} onClick={() => set(offset + size)}>
        Next
        <ArrowRight />
      </button>
    </div>
  );
}
export function Data({ app, path, cycle }: TabProps) {
  const [selected, set] = useState(app.tables[0]?.name || "");
  const [offset, page] = useState(0);
  const table = app.tables.find((t) => t.name === selected) ?? app.tables[0];
  if (!table)
    return (
      <div class="panel">
        <Empty
          icon={Database}
          title="No tables defined"
          description="Add a table to your backend schema and deploy the app."
        />
      </div>
    );
  return (
    <div class="panel">
      <div class="subhead">
        <div class="row">
          <select
            aria-label="Table"
            onChange={(e) => {
              set(e.currentTarget.value);
              page(0);
            }}
            value={table.name}
          >
            {app.tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.count})
              </option>
            ))}
          </select>
        </div>
        <a class="button" href={endpoint + path + "/db/export"} download>
          <ArrowDownToLine />
          Export SQLite
        </a>
      </div>
      <Records
        cycle={cycle}
        path={path}
        name={table.name}
        offset={offset}
        fields={Object.keys(app.manifest.schema[table.name].fields)}
      />
      <Pages offset={offset} set={page} more={table.count > offset + pageSize} />
    </div>
  );
}
function Records({
  cycle,
  path,
  name,
  offset,
  fields,
}: {
  cycle: number;
  path: string;
  name: string;
  offset: number;
  fields: string[];
}) {
  const { data, error } = useLoad<{ rows: Record<string, Value>[] }>(
    path + "/db/rows?table=" + name + "&offset=" + offset + "&limit=" + pageSize,
    cycle,
  );
  const columns = [...fields, "id", "createdAt", "updatedAt"];
  const [expanded, set] = useState("");
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Busy />;
  if (!data.rows.length)
    return (
      <Empty
        icon={Database}
        title="This table is empty"
        description="Records will appear when the app saves data."
      />
    );
  return (
    <div class="scroll">
      <table class="records">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={String(row.id)}>
              {columns.map((col) => {
                const value = row[col];
                const key = String(row.id) + ":" + col;
                const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "—");
                return (
                  <td key={key}>
                    <button
                      class={"cell " + (expanded === key ? "expanded" : "")}
                      onClick={() => set(expanded === key ? "" : key)}
                      title="Expand value"
                    >
                      {text}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Storage({ path, cycle, refresh, app }: TabProps) {
  const [offset, page] = useState(0);
  const { data, error } = useLoad<StoredFile[]>(path + "/files?offset=" + offset, cycle);
  const task = useTask();
  return (
    <>
      <ErrorBox error={error} />
      {task.feedback}
      <div class="panel">
        <div class="subhead">
          <h3>Uploaded files</h3>
          <span class="muted">
            {app.stats.files} files · {bytes(app.stats.fileBytes)}
          </span>
        </div>
        {!data ? (
          <Busy />
        ) : !data.length ? (
          <Empty
            icon={Files}
            title="No files here"
            description="Uploads from the SDK or CLI appear here."
          />
        ) : (
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Owner</th>
                  <th>Access</th>
                  <th>Size</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((file) => (
                  <tr key={file.key}>
                    <td>
                      <b>{file.name}</b>
                      <small>{date(Date.parse(file.createdAt))}</small>
                    </td>
                    <td>
                      <code title={file.owner}>{file.owner.slice(0, 12)}…</code>
                    </td>
                    <td>{file.visibility}</td>
                    <td>{bytes(file.size)}</td>
                    <td>
                      <div class="row">
                        <a
                          class="button ghost icon"
                          download={file.name}
                          title="Download"
                          href={endpoint + path + "/files/" + file.key}
                        >
                          <ArrowDownToLine />
                        </a>
                        <button
                          class="ghost icon danger"
                          title="Delete file"
                          disabled={task.pending || app.status !== "active"}
                          onClick={() => {
                            if (confirm(`Permanently delete “${file.name}”?`))
                              void task.run(async () => {
                                await api(path + "/files/" + file.key, undefined, "DELETE");
                                refresh();
                              });
                          }}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(offset > 0 || app.stats.files > 100) && (
          <Pages offset={offset} set={page} size={100} more={app.stats.files > offset + 100} />
        )}
      </div>
      <p class="count">
        Private files are visible to the uploader and the app backend. Shared files follow app access.
      </p>
    </>
  );
}

type Entry = { at: number; message: string; level: string };
export function Logs({ cycle, path }: TabProps) {
  const { data, error } = useLoad<Entry[]>(path + "/logs", cycle);
  const [filter, set] = useState("");
  const rows = data?.filter((l) => !filter || l.level === filter);
  return (
    <div class="panel">
      <div class="subhead">
        <h3>Recent logs</h3>
        <select value={filter} aria-label="Log level" onChange={(e) => set(e.currentTarget.value)}>
          <option value="">All levels</option>
          <option value="info">Info</option>
          <option value="warn">Warnings</option>
          <option value="error">Errors</option>
        </select>
      </div>
      <ErrorBox error={error} />
      {!rows ? (
        <Busy />
      ) : !rows.length ? (
        <Empty
          icon={ScrollText}
          title="No matching logs"
          description="Use ctx.log.info() inside a handler or refresh after a request."
        />
      ) : (
        <div class="logs">
          {rows.map((row, i) => (
            <div key={i}>
              <time title={date(row.at)}>{new Date(row.at).toLocaleTimeString()}</time>
              <span class={"level " + row.level}>{row.level}</span>
              <pre>{row.message}</pre>
              <CopyButton text={row.message} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
