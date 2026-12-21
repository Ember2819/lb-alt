import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import ignore from "ignore";
import { z } from "zod";
import { slug } from "../host/config.js";
import {
  archive,
  assetName,
  checkArtifact,
  secrets,
  sourceName,
  uiStyles,
  type Archive,
} from "../runtime/artifact.js";
import { random } from "../runtime/crypto.js";
import { ensure, parse } from "../runtime/validation.js";

const require = createRequire(import.meta.url);
export const root = fileURLToPath(new URL("../../", import.meta.url));
export const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const sdk = join(root, "dist/sdk");
const preact = dirname(require.resolve("preact/package.json"));
export const projectSchema = z.strictObject({
  name: slug,
  tailwind: z.boolean().optional(),
  id: z.string().optional(),
  server: z.string().optional(),
});
export type Project = z.infer<typeof projectSchema>;
// Keep the Preact renderer, JSX factory, hooks and client on the same instance.
// These names are part of the format 2 ABI, including for archived releases.
const browserModules = new Map([
  ["pierkit/client", "client"],
  ["pierkit/ui", "ui"],
  ["preact", "preact"],
  ["preact/hooks", "hooks"],
  ["preact/jsx-runtime", "jsx"],
  ["preact/jsx-dev-runtime", "jsx"],
]);
export function project(dir: string): Project {
  const file = join(dir, "pierkit.json");
  ensure(existsSync(file), "No pierkit.json here. Enter an app directory or run pierkit init.");
  return parse(projectSchema, JSON.parse(readFileSync(file, "utf8")));
}
export function atomic(file: string, content: string | Buffer, mode = 0o600) {
  const tmp = file + "." + random(8) + ".tmp";
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, content, { mode, flag: "wx" });
  renameSync(tmp, file);
}
export function config(dir: string) {
  const tsconfig = {
    compilerOptions: {
      target: "ES2023",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      jsxImportSource: "preact",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      types: [],
      lib: ["ES2023", "DOM", "DOM.Iterable"],
      paths: {
        "pierkit/*": [join(sdk, "*.d.ts")],
        preact: [join(preact, "src/index.d.ts")],
        "preact/*": [join(preact, "*/src/index.d.ts")],
      },
    },
    include: ["../client/**/*", "../server/**/*", "../shared/**/*", "./assets.d.ts"],
  };
  const folder = join(dir, ".pierkit");
  const file = join(folder, "tsconfig.json");
  atomic(file, JSON.stringify(tsconfig, null, 2));
  atomic(join(folder, "assets.d.ts"), 'declare module "*.css";\n');
  return file;
}
export function typecheck(dir: string) {
  try {
    execFileSync(
      process.execPath,
      [require.resolve("typescript/bin/tsc"), "-p", config(dir), "--pretty", "false"],
      { cwd: dir, stdio: "pipe" },
    );
  } catch (e) {
    const err = e as Error & { stdout?: Buffer; stderr?: Buffer };
    throw new Error(err.stdout?.toString().trim() || err.stderr?.toString().trim() || err.message);
  }
}
export function readEnv(file: string) {
  ensure(lstatSync(file).isFile(), "Use a regular file for secrets.");
  return parse(secrets, parseEnv(readFileSync(file, "utf8")));
}
function walk(dir: string, base: string, accept: (path: string) => boolean) {
  const paths: string[] = [];
  // Ignore private files even when a project has no Git repository or Git executable.
  type Filter = (file: string) => boolean;
  function filter(rel: string): Filter {
    const file = join(dir, rel, ".gitignore");
    if (!existsSync(file)) return () => false;
    ensure(lstatSync(file).isFile(), "Use a regular .gitignore file.");
    const rules = ignore().add(readFileSync(file, "utf8"));
    return (path) => rules.ignores(rel ? path.slice(rel.length + 1) : path);
  }
  function visit(rel: string, parents: Filter[]) {
    const path = join(dir, rel);
    ensure(!lstatSync(path).isSymbolicLink(), `Symlinks are excluded from builds: ${rel}`);
    const filters = [...parents, filter(rel)];
    for (const name of readdirSync(path, { withFileTypes: true })) {
      if (name.name.startsWith(".") || name.name === "node_modules") continue;
      const file = rel + "/" + name.name;
      if (filters.some((excludes) => excludes(name.isDirectory() ? file + "/" : file))) continue;
      if (name.isDirectory()) visit(file, filters);
      else if (name.isFile() && accept(file)) paths.push(file);
    }
  }
  const root = filter("");
  if (existsSync(join(dir, base)) && !root(base + "/")) visit(base, [root]);
  return paths;
}
function readAssets(dir: string) {
  const files = walk(dir, "public", (p) => assetName.safeParse(p.slice(7)).success);
  return Object.fromEntries(files.map((p) => [p.slice(7), readFileSync(join(dir, p), "base64")]));
}
export function sources(dir: string): Archive {
  const files = ["server", "client", "shared", "public"].flatMap((base) =>
    walk(dir, base, (p) => sourceName.safeParse(p).success),
  );
  const visible = new Set<string>();
  if (existsSync(join(dir, ".git"))) {
    try {
      for (const path of execFileSync(
        "git",
        [
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          "server",
          "client",
          "shared",
          "public",
        ],
        { cwd: dir, encoding: "utf8", stdio: "pipe" },
      ).split("\0"))
        visible.add(path);
    } catch {
      throw new Error(
        "Could not read Git exclusions. Check the Git installation and repository before saving source.",
      );
    }
  } else for (const p of files) visible.add(p);
  return parse(
    archive,
    Object.fromEntries(
      files.filter((p) => visible.has(p)).map((p) => [p, readFileSync(join(dir, p), "base64")]),
    ),
  );
}

export async function compile(dir: string, dev = false) {
  dir = realpathSync(dir);
  const cfg = project(dir);
  const { build, transform } = await import("esbuild");
  const candidates = new Set<string>();
  let usesUi = false;
  async function bundle(side: "server" | "client") {
    const client = side === "client";
    const result = await build({
      absWorkingDir: dir,
      write: false,
      bundle: true,
      format: "iife",
      target: "es2022",
      platform: "browser",
      jsx: "automatic",
      jsxImportSource: "preact",
      minifySyntax: client && !dev,
      minifyWhitespace: client && !dev,
      logLevel: "silent",
      tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
      ...(client
        ? {
            stdin: {
              contents: `import {start} from "pierkit/client";start(() => import("pierkit:app"),${dev});`,
              resolveDir: dir,
              sourcefile: "entry.tsx",
              loader: "tsx" as const,
            },
          }
        : { entryPoints: ["server/index.ts"], globalName: "__pierkit" }),
      outdir: join(dir, ".pierkit", "out"),
      plugins: [
        {
          name: "pierkit",
          setup(api) {
            if (client) {
              // Delay application initialization until the release listener is
              // ready. A static re-export still catches missing App exports at build time.
              api.onResolve({ filter: /^pierkit:app$/ }, () => ({ path: "entry", namespace: "app" }));
              api.onLoad({ filter: /.*/, namespace: "app" }, () => ({
                contents: 'export { App } from "./client/index.tsx";',
                resolveDir: dir,
              }));
            }
            api.onResolve({ filter: /^(pierkit\/|preact(\/|$))/ }, ({ path }) => {
              const shared = client
                ? browserModules.get(path)
                : path === "pierkit/server"
                  ? "server"
                  : undefined;
              if (shared) {
                if (shared === "ui") usesUi = true;
                return { path: shared, namespace: "runtime-v1" };
              }
              if (client && path.startsWith("preact/"))
                return { path: fileURLToPath(import.meta.resolve(path)) };
              throw new Error(`Do not import ${path} into ${side} code. Use import type for types.`);
            });
            api.onLoad({ filter: /.*/, namespace: "runtime-v1" }, ({ path }) => ({
              contents: `module.exports = __pierkitV1.${path};`,
            }));
            api.onLoad({ filter: /.*/ }, ({ path }) => {
              const real = realpathSync(path);
              if (real.startsWith(sdk + sep) || real.startsWith(preact + sep)) return;
              const rel = relative(dir, real).split(sep).join("/");
              if (rel.startsWith("node_modules/") && !rel.includes("/.")) return;
              if (
                ![side + "/", "shared/"].some((p) => rel.startsWith(p)) ||
                !sourceName.safeParse(rel).success
              ) {
                throw new Error(
                  `${side} code cannot include ${rel}. Keep imports in ${side}/ or shared/.`,
                );
              }
              if (client && cfg.tailwind !== false && /\.[jt]sx?$/.test(path)) candidates.add(real);
              if (!client && path.endsWith(".css")) throw new Error("Import CSS from client code.");
            });
          },
        },
      ],
    });
    // esbuild's identifier choices depend on every input, including CSS.
    // Minify names in the JS alone so a style edit cannot remount the app.
    let code = result.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
    if (client && !dev) code = (await transform(code, { minify: true, target: "es2022" })).code;
    return {
      code,
      css: result.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "",
    };
  }
  const [server, client] = await Promise.all([bundle("server"), bundle("client")]);
  let css = (usesUi ? uiStyles + "\n" : "") + client.css;
  if (cfg.tailwind !== false) {
    const [{ compile }, { Scanner }] = await Promise.all([
      import("tailwindcss"),
      import("@tailwindcss/oxide"),
    ]);
    const engine = await compile(readFileSync(require.resolve("tailwindcss/index.css"), "utf8"));
    const tokens = new Scanner({}).scanFiles(
      [...candidates].map((file) => ({
        content: readFileSync(file, "utf8"),
        extension: extname(file).slice(1),
      })),
    );
    css = engine.build(tokens) + "\n" + css;
  }
  return checkArtifact({
    format: 2,
    server: server.code,
    client: client.code,
    css,
    assets: readAssets(resolve(dir)),
  });
}
