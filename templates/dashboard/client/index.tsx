import { useState } from "preact/hooks";
import { createClient, useAuth } from "pierkit/client";
import {
  Account,
  Badge,
  Button,
  Calendar,
  Card,
  Chart,
  Dashboard,
  DataTable,
  Dialog,
  EmptyState,
  FileManager,
  Form,
  Grid,
  Icon,
  Kanban,
  Metric,
  Row,
  Select,
  Sidebar,
  TextField,
  type Mode,
} from "pierkit/ui";
import type app from "../server/index";
import "./style.css";

const client = createClient<typeof app>();
const views = [
  { value: "Overview", label: "Overview", icon: <Icon name="overview" /> },
  { value: "Board", label: "Board", icon: <Icon name="board" /> },
  { value: "Calendar", label: "Calendar", icon: <Icon name="calendar" /> },
  { value: "Files", label: "Files", icon: <Icon name="folder" /> },
] as const;
type View = (typeof views)[number]["value"];
const stages = [
  { value: "Planned", label: "Planned", tone: "iris" },
  { value: "In progress", label: "In progress", tone: "peach" },
  { value: "Done", label: "Done", tone: "mint" },
] as const;
type Stage = (typeof stages)[number]["value"];
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
const shortDate = (day: string) =>
  new Date(day + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function App() {
  const me = useAuth();
  const projects = client.useQuery("projects");
  const [view, show] = useState<View>("Overview");
  const [mode, theme] = useState<Mode>("auto");
  const [day, select] = useState(today);
  const [creating, create] = useState(false);
  const [error, fail] = useState("");
  const [pending, setBusy] = useState(false);
  const [title, rename] = useState("");
  const [due, schedule] = useState(today);
  const [stage, setStage] = useState<Stage>("Planned");
  const rows = projects ?? [];
  const [removing, remove] = useState<(typeof rows)[number]>();
  const totals = stages.map((s) => ({
    ...s,
    value: rows.filter((row) => row.stage === s.value).length,
  }));
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.due] = (counts[row.due] ?? 0) + 1;
  const completed = totals[2].value;
  const percent = rows.length ? Math.round((100 * completed) / rows.length) : 0;
  function close() {
    create(false);
    remove(undefined);
    fail("");
  }
  async function run(action: () => Promise<unknown>) {
    if (pending) return;
    setBusy(true);
    fail("");
    try {
      await action();
      close();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const open = () => {
    rename("");
    setStage("Planned");
    schedule(view === "Calendar" ? day : today());
    create(true);
  };
  const task = (row: (typeof rows)[number]) => (
    <>
      <strong>{row.title}</strong>
      <Row>
        <small>Due {shortDate(row.due)}</small>
        {row.createdBy === me.userId && (
          <Button variant="text" aria-label={"Delete " + row.title} onClick={() => remove(row)}>
            <Icon name="remove" size={17} />
          </Button>
        )}
      </Row>
    </>
  );
  return (
    <Dashboard
      mode={mode}
      title={view === "Overview" ? "Project overview" : view}
      description={
        view === "Overview" ? "Track upcoming deadlines and your team’s progress." : undefined
      }
      sidebar={
        <Sidebar<View>
          brand={
            <>
              <Icon name="spark" />
              Daymark
            </>
          }
          value={view}
          onChange={show}
          items={views}
          footer={<Account />}
        />
      }
      actions={
        <>
          <Button
            variant="outline"
            aria-label="Switch theme"
            onClick={() =>
              theme(
                (mode === "auto" ? matchMedia("(prefers-color-scheme: dark)").matches : mode === "dark")
                  ? "light"
                  : "dark",
              )
            }
          >
            <Icon name={mode === "dark" ? "sun" : "moon"} />
          </Button>
          {view !== "Files" && (
            <Button onClick={open}>
              <Icon name="add" />
              New project
            </Button>
          )}
        </>
      }
    >
      {error && !creating && !removing && <p role="alert">{error}</p>}
      {view === "Overview" && (
        <>
          <Grid min={148}>
            <Metric
              label="Projects"
              value={projects ? rows.length : "—"}
              tone="primary"
              icon={<Icon name="folder" />}
            />
            <Metric
              label="In progress"
              value={projects ? totals[1].value : "—"}
              tone="peach"
              icon={<Icon name="board" />}
            />
            <Metric
              label="Due today"
              value={projects ? rows.filter((r) => r.due === today() && r.stage !== "Done").length : "—"}
              tone="lemon"
              icon={<Icon name="calendar" />}
            />
            <Metric
              label="Done"
              value={projects ? completed : "—"}
              tone="mint"
              icon={<Icon name="check" />}
            />
          </Grid>
          <div class="dm-pair">
            <Card
              title="By stage"
              actions={
                <Button variant="tonal" onClick={() => show("Board")}>
                  Open board <Icon name="right" size={16} />
                </Button>
              }
            >
              <Chart data={totals} label="Projects by stage" />
            </Card>
            <Card title="Completion" tone="iris">
              <div class="dm-art">
                <svg viewBox="0 0 240 164" aria-hidden="true">
                  {Array.from({ length: 12 }, (_, i) => (
                    <ellipse
                      key={i}
                      rx="25"
                      ry="45"
                      cx="120"
                      cy="47"
                      transform={"rotate(" + i * 30 + " 120 82)"}
                      fill="var(--pk-brand)"
                    />
                  ))}
                  <circle cx="120" cy="82" r="53" fill="var(--pk-paper)" />
                  <circle
                    cx="120"
                    cy="82"
                    r="58"
                    fill="none"
                    stroke="#dbf880"
                    stroke-width="8"
                    pathLength="100"
                    stroke-dasharray={percent + " 100"}
                    transform="rotate(-90 120 82)"
                  />
                  <path d="M30 0q0 25 25 25-25 0-25 25 0-25-25-25 25 0 25-25" fill="var(--pk-brand)" />
                  <path d="M208 89q0 36 31 36-31 0-31 36 0-36-31-36 31 0 31-36" fill="#ff925d" />
                </svg>
                <b>{projects ? percent + "%" : "—"}</b>
              </div>
            </Card>
          </div>
          <Card title="Projects" actions={<small>Latest 200</small>}>
            {!projects ? (
              <p role="status">Loading projects…</p>
            ) : rows.length ? (
              <DataTable
                rows={rows}
                rowKey={(r) => r.id}
                label="Projects"
                columns={[
                  { label: "Project", value: (r) => r.title },
                  {
                    label: "Stage",
                    value: (r) => r.stage,
                    render: (r) => (
                      <Badge tone={stages.find((s) => s.value === r.stage)?.tone}>{r.stage}</Badge>
                    ),
                  },
                  { label: "Due", value: (r) => r.due, render: (r) => shortDate(r.due) },
                  {
                    label: "Created by",
                    value: (r) => (r.createdBy === me.userId ? "You" : "Teammate"),
                    render: (r) =>
                      r.createdBy === me.userId ? (
                        <Row>
                          You
                          <Button
                            variant="text"
                            aria-label={"Delete " + r.title}
                            onClick={() => remove(r)}
                          >
                            <Icon name="remove" size={16} />
                          </Button>
                        </Row>
                      ) : (
                        "Teammate"
                      ),
                  },
                ]}
              />
            ) : (
              <EmptyState title="No projects yet">
                <Button variant="tonal" onClick={open}>
                  Create your first project
                </Button>
              </EmptyState>
            )}
          </Card>
        </>
      )}
      {view === "Board" && (
        <Kanban
          items={rows}
          columns={stages}
          rowKey={(r) => r.id}
          stage={(r) => r.stage}
          render={task}
          onMove={(row, stage) => void run(() => client.mutate("move", { id: row.id, stage }))}
        />
      )}
      {view === "Calendar" && (
        <Grid min={310}>
          <Card>
            <Calendar value={day} onChange={select} counts={counts} />
          </Card>
          <Card title={"Due " + shortDate(day)}>
            {counts[day] ? (
              rows
                .filter((r) => r.due === day)
                .map((r) => (
                  <div class="dm-agenda" key={r.id}>
                    {task(r)}
                    <Badge>{r.stage}</Badge>
                  </div>
                ))
            ) : (
              <EmptyState title="Nothing due" />
            )}
          </Card>
        </Grid>
      )}
      {view === "Files" && (
        <Card title="Team files">
          <FileManager shared />
        </Card>
      )}
      <Dialog open={creating} title="New project" onClose={close}>
        <Form
          onSubmit={() =>
            void run(async () => {
              await client.mutate("add", { title, due, stage });
              select(due);
            })
          }
        >
          <TextField
            label="Project name"
            required
            autoFocus
            maxLength={100}
            value={title}
            onInput={(e) => rename(e.currentTarget.value)}
          />
          <TextField
            type="date"
            label="Due date"
            required
            value={due}
            onInput={(e) => schedule(e.currentTarget.value)}
          />
          <Select label="Stage" value={stage} onChange={(e) => setStage(e.currentTarget.value as Stage)}>
            {stages.map((s) => (
              <option value={s.value} key={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={pending || !title.trim()}>
            Create project
          </Button>
        </Form>
      </Dialog>
      <Dialog open={!!removing} title="Delete this project?" onClose={close}>
        <p>{removing?.title}</p>
        {error && <p role="alert">{error}</p>}
        <Row>
          <Button variant="tonal" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => removing && void run(() => client.mutate("remove", { id: removing.id }))}
          >
            Delete project
          </Button>
        </Row>
      </Dialog>
    </Dashboard>
  );
}
