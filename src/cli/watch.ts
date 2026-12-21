import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

// Subscribe before the first build. A burst of saves, including changes made while
// a build is running, needs at most one more build of the latest project.
export async function watchProject(
  dir: string,
  local: boolean,
  build: (superseded: () => boolean) => Promise<void>,
) {
  const folders = ["server", "client", "shared", "public"];
  const watchers: FSWatcher[] = [];
  let stopped = false;
  let failure: Error | undefined;
  let generation = 0;
  let timer: NodeJS.Timeout | undefined;
  let ready = true;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  const fail = (error: Error) => {
    failure = error;
    stop();
  };
  const refresh = () => {
    generation++;
    ready = false;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        ready = true;
        wake?.();
      },
      local ? 120 : 500,
    );
  };
  function syncFolders() {
    while (watchers.length > 1) watchers.pop()!.close();
    for (const folder of folders) {
      const path = join(dir, folder);
      if (existsSync(path)) watchers.push(watch(path, { recursive: true }, refresh).on("error", fail));
    }
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const root = watch(dir, (_, file) => {
      if (!file || folders.includes(file)) {
        try {
          syncFolders();
        } catch (e) {
          fail(e as Error);
        }
        refresh();
      } else if (file === "pierkit.json" || file === ".gitignore" || (local && file === ".env.server")) {
        refresh();
      }
    });
    watchers.push(root.on("error", fail));
    syncFolders();
    while (!stopped) {
      if (!ready)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      if (stopped) break;
      ready = false;
      const start = generation;
      await build(() => stopped || generation !== start);
    }
    if (failure) throw failure;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  }
}
