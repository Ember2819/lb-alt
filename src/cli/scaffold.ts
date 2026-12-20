import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { slug } from "../host/config.js";
import { archive, type Archive } from "../runtime/artifact.js";
import { ensure, parse } from "../runtime/validation.js";
import { atomic, config, root, type Project } from "./compiler.js";

export const templates = ["board", "todo", "guestbook", "blank", "dashboard"] as const;
const allowed = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "README",
  "README.md",
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
]);
const ignore = [".pierkit/", ".env*", "node_modules/", "*.sqlite*", "*.tgz"].join("\n");

function into(dir: string, name: string, text: string) {
  const file = join(dir, name);
  if (existsSync(file)) {
    ensure(lstatSync(file).isFile(), `Refusing to replace ${name}.`);
    const old = readFileSync(file, "utf8");
    if (old.includes(text)) return;
    writeFileSync(file, old.trimEnd() + "\n\n" + text.trim() + "\n");
  } else writeFileSync(file, text.trim() + "\n", { flag: "wx" });
}
function initGit(dir: string) {
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  try {
    run("rev-parse", "--show-toplevel");
    return;
  } catch {}
  try {
    run("init", "--quiet");
    try {
      run("var", "GIT_AUTHOR_IDENT");
      run("var", "GIT_COMMITTER_IDENT");
    } catch {
      return;
    }
    run(
      "add",
      "--",
      "client",
      "server",
      "public",
      "shared",
      "pierkit.json",
      "tsconfig.json",
      ".gitignore",
      "AGENTS.md",
      "CLAUDE.md",
    );
    run("commit", "-qm", "Create Pierkit app");
  } catch {
    console.error("Git initialization or commit skipped. App files are ready.");
  }
}
export function scaffold(
  path: string,
  template: string,
  git: boolean,
  name?: string,
  clone?: { archive: Archive; project: Project },
) {
  const dir = resolve(path);
  ensure(
    templates.some((t) => t === template),
    "Unknown template. Choose " + templates.join(", ") + ".",
  );
  const project: Project = clone?.project ?? {
    name: parse(
      slug,
      name ||
        basename(dir)
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-"),
    ),
  };
  if (existsSync(dir)) {
    ensure(!clone && lstatSync(dir).isDirectory(), "Choose a new directory.");
    const existing = readdirSync(dir);
    ensure(
      existing.every((f) => f.startsWith(".") || allowed.has(f)) && !existing.includes(".pierkit"),
      "Choose an empty directory or a new Git repository. No files were changed.",
    );
    for (const name of ["AGENTS.md", "CLAUDE.md", ".gitignore"])
      if (existing.includes(name)) ensure(lstatSync(join(dir, name)).isFile(), "Unsafe file: " + name);
  }
  const files = clone && parse(archive, clone.archive);
  mkdirSync(dir, { recursive: true });
  for (const folder of ["client", "server", "shared", "public"])
    mkdirSync(join(dir, folder), { recursive: true });
  if (files) {
    for (const [file, value] of Object.entries(files))
      atomic(join(dir, file), Buffer.from(value, "base64"), 0o644);
  } else {
    cpSync(join(root, "templates", template), dir, { recursive: true });
    copyFileSync(join(root, "templates/icon.svg"), join(dir, "public/favicon.svg"));
  }
  atomic(join(dir, "pierkit.json"), JSON.stringify(project, null, 2) + "\n", 0o644);
  atomic(join(dir, "tsconfig.json"), '{ "extends": "./.pierkit/tsconfig.json" }\n', 0o644);
  into(dir, "AGENTS.md", readFileSync(join(root, "templates/AGENTS.md"), "utf8"));
  into(dir, "CLAUDE.md", "@AGENTS.md");
  into(dir, ".gitignore", ignore);
  config(dir);
  if (git) initGit(dir);
  return { directory: dir, name: project.name, template: clone ? undefined : template };
}
