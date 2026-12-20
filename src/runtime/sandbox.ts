import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Invocation, Message, WorkerMessage } from "../sdk/protocol.js";
import { maxMessage } from "./database.js";
import { ensure, Problem, record } from "./validation.js";

export type Logger = (level: "info" | "warn" | "error", message: string) => void;
type Bridge = (op: string, data: unknown, signal: AbortSignal) => unknown;
type Task = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  controller: AbortController;
  timer: NodeJS.Timeout;
  bridge?: Bridge;
  calls: number;
  outstanding: number;
  logs: number;
};

function executable() {
  // Resolve the actual binary even when npm lifecycle scripts are disabled.
  const deno = createRequire(import.meta.url).resolve("deno/package.json");
  const os =
    process.platform === "linux" ? `linux-${process.arch}-glibc` : `${process.platform}-${process.arch}`;
  return join(
    dirname(createRequire(deno).resolve(`@deno/${os}/package.json`)),
    process.platform === "win32" ? "deno.exe" : "deno",
  );
}
export class Sandbox {
  private process: ChildProcessWithoutNullStreams;
  private current?: Task;
  private stderr = "";
  private output = "";
  closed = false;
  readonly started = performance.now();
  get pid() {
    return this.closed ? undefined : this.process.pid;
  }
  constructor(
    private log: Logger,
    heapMiB = 96,
  ) {
    const bin = executable();
    const dir = mkdtempSync(join(tmpdir(), "pierkit-"));
    const child = (this.process = spawn(
      bin,
      [
        "run",
        "--quiet",
        "--no-config",
        "--no-lock",
        "--no-npm",
        "--no-remote",
        "--no-code-cache",
        "--no-prompt",
        "--cached-only",
        "--v8-flags=--max-old-space-size=" + heapMiB,
        fileURLToPath(new URL("./worker.js", import.meta.url)),
      ],
      { cwd: dir, env: { DENO_DIR: dir, DENO_NO_UPDATE_CHECK: "1", NO_COLOR: "1" }, stdio: "pipe" },
    ));
    child.once("close", () => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
      if (!this.closed && this.stderr) this.log("error", this.stderr);
      this.close(new Problem(502, "Backend process exited."));
    });
    child.on("error", (e) => this.close(e));
    child.stdin.on("error", () => this.close());
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-3000);
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      try {
        this.output += chunk;
        ensure(this.output.length <= maxMessage, "Backend response too large.", 502);
        let stop: number;
        while ((stop = this.output.indexOf("\n")) >= 0) {
          const line = this.output.slice(0, stop);
          this.output = this.output.slice(stop + 1);
          this.receive(JSON.parse(line));
        }
      } catch {
        this.close(new Problem(502, "Invalid backend response."));
      }
    });
  }

  private write(message: Message) {
    if (!this.closed) this.process.stdin.write(JSON.stringify(message) + "\n");
  }

  private receive(message: WorkerMessage) {
    record(message);
    const task = this.current;
    ensure(task, "Unexpected worker activity.");
    if (message.type === "log") {
      if (
        task.logs++ < 25 &&
        typeof message.message === "string" &&
        ["info", "warn", "error"].includes(message.level)
      ) {
        this.log(message.level, message.message.slice(0, 4000));
      }
      return;
    }
    if (message.type === "call") {
      ensure(
        task.bridge && typeof message.op === "string" && Number.isSafeInteger(message.id),
        "Invalid operation.",
      );
      ensure(++task.calls <= 500 && ++task.outstanding <= 64, "Exceeded operation budget.");
      // Synchronous operations happen before the next message is processed.
      try {
        const value = task.bridge(message.op, message.data, task.controller.signal);
        if (value instanceof Promise) {
          void value.then(
            (v) => this.reply(task, message.id, v),
            (e) => this.replyError(task, message.id, e),
          );
        } else this.reply(task, message.id, value);
      } catch (e) {
        this.replyError(task, message.id, e);
      }
      return;
    }
    ensure(message.type === "result", "Invalid backend result.");
    if (task.outstanding)
      return this.close(new Problem(500, "Handler returned with pending operations."));
    task.controller.abort();
    clearTimeout(task.timer);
    this.current = undefined;
    if (message.error) {
      const status =
        Number.isInteger(message.status) && message.status! >= 400 && message.status! < 500
          ? message.status!
          : 500;
      task.reject(
        new Problem(
          status,
          status === 500 ? "The server handler failed." : String(message.error).slice(0, 512),
          "handler_error",
        ),
      );
    } else task.resolve(message.value);
  }
  private reply(task: Task, id: number, value: unknown, error?: string) {
    if (this.current !== task) return;
    task.outstanding--;
    this.write({ type: "reply", id, value, error });
  }
  private replyError(task: Task, id: number, e: unknown) {
    this.reply(task, id, undefined, e instanceof Problem ? e.message : "Operation failed.");
  }
  execute(
    message: { type: "load"; code: string } | { type: "run"; call: Invocation },
    time: number,
    bridge?: Bridge,
  ) {
    ensure(!this.closed && !this.current, "Backend unavailable.", 503);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => this.close(new Problem(504, "Handler exceeded its time limit.")),
        time,
      );
      this.current = {
        resolve,
        reject,
        timer,
        bridge,
        controller: new AbortController(),
        calls: 0,
        outstanding: 0,
        logs: 0,
      };
      this.write(message);
    });
  }
  close(reason: Error = new Problem(503, "Backend stopped.")) {
    if (this.closed) return;
    this.closed = true;
    this.process.kill("SIGKILL");
    const task = this.current;
    if (task) {
      clearTimeout(task.timer);
      task.controller.abort();
      this.current = undefined;
      task.reject(reason);
    }
  }
}
