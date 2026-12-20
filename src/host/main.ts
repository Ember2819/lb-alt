import { Gateway, listen } from "./gateway.js";
import { loadSettings } from "./config.js";
process.umask(0o077);
const config = loadSettings(process.env.PIERKIT_CONFIG || "/etc/pierkit/host.json");
const app = new Gateway(process.env.PIERKIT_DATA || "/data", config);
await listen(app.internal, 8788, "0.0.0.0");
await listen(app.server, 8787, "0.0.0.0");
console.info(`Pierkit ready at https://${app.console}`);
const { memoryMiB, cpu, limit, idleSeconds } = app.apps.resources;
console.info(
  `Runtime budget: ${memoryMiB} MiB, ${cpu} CPU, worker limit ${limit}, ${idleSeconds}s idle timeout`,
);
async function stop() {
  const timer = setTimeout(() => process.exit(1), 45000).unref();
  await app.close();
  clearTimeout(timer);
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
