import { build } from "esbuild";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, sources } from "../dist/cli/compiler.js";
import { templates } from "../dist/cli/scaffold.js";

copyFileSync("src/sdk/ui.css", "dist/sdk/ui.css");
chmodSync("dist/cli/main.js", 0o755);
mkdirSync("dist/ui", { recursive: true });
// Serve these from the running host, including the local CLI's dev gateway.
for (const [entry, globalName] of [
  ["browser", "__pierkitV1"],
  ["legacy", "__pierkitLegacy"],
]) {
  await build({
    entryPoints: [`src/sdk/${entry}.ts`],
    outfile: `dist/runtime/${entry}.js`,
    bundle: true,
    jsx: "automatic",
    jsxImportSource: "preact",
    target: "es2022",
    format: "iife",
    globalName,
    minify: true,
    legalComments: "eof",
  });
}
await build({
  entryPoints: ["src/ui/console.tsx", "src/ui/login.tsx"],
  outdir: "dist/ui",
  bundle: true,
  jsx: "automatic",
  jsxImportSource: "preact",
  target: "es2022",
  format: "esm",
  minify: true,
  legalComments: "eof",
});
for (const font of ["geist", "geist-mono"]) {
  const pkg = "node_modules/@fontsource-variable/" + font;
  copyFileSync(
    pkg + "/files/" + font + "-latin-wght-normal.woff2",
    "dist/ui/" + (font === "geist" ? "geist" : "mono") + ".woff2",
  );
}
const bundled = [
  "preact",
  "tailwindcss",
  "lucide-preact",
  "@fontsource-variable/geist",
  "@fontsource-variable/geist-mono",
];
writeFileSync(
  "dist/ui/notices.txt",
  bundled
    .map((pkg) => pkg + "\n\n" + readFileSync("node_modules/" + pkg + "/LICENSE", "utf8"))
    .join("\n\n"),
);
copyFileSync("src/ui/styles.css", "dist/ui/styles.css");
copyFileSync("assets/icon.svg", "dist/ui/icon.svg");
mkdirSync("dist/host/starters", { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "pierkit-starters-"));
try {
  for (const name of templates) {
    const path = join(temp, name);
    cpSync("templates/" + name, path, { recursive: true });
    mkdirSync(join(path, "public"), { recursive: true });
    copyFileSync("templates/icon.svg", join(path, "public/favicon.svg"));
    writeFileSync(join(path, "pierkit.json"), JSON.stringify({ name }));
    const artifact = await compile(path);
    writeFileSync(
      "dist/host/starters/" + name + ".json",
      JSON.stringify({ artifact, source: sources(path) }),
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
