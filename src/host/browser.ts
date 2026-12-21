import { readFileSync } from "node:fs";
import { uiStyles } from "../runtime/artifact.js";
import { digest } from "../runtime/crypto.js";

// Read trusted build outputs once. No app source is read or executed here.
const runtime = readFileSync(new URL("../runtime/browser.js", import.meta.url), "utf8");
const legacy = readFileSync(new URL("../runtime/legacy.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../sdk/ui.css", import.meta.url), "utf8");
export const browserVersion = digest([runtime, legacy, styles].map(digest).join(".")).slice(0, 20);

// App bytes stay immutable in the release archive. Only the response to an
// authorized browser includes the host runtime. All bindings are script-local.
export function browserScript(format: number, code: string) {
  if (format === 1)
    return `(()=>{\n${legacy}\n((EventSource)=>{\n${code}\n})(__pierkitLegacy.events);\n})();`;
  return `(()=>{\n${runtime}\n${code}\n})();`;
}

export function browserStyles(format: number, code: string) {
  return format === 1 ? code : code.replace(uiStyles, () => styles);
}
