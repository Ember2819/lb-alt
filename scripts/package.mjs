import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
mkdirSync("dist/install", { recursive: true });
const [pkg] = JSON.parse(
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "pack",
      "--silent",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      "dist/install",
    ],
    { encoding: "utf8" },
  ),
);
renameSync("dist/install/" + pkg.filename, "dist/install/pierkit.tgz");
console.log(`CLI tarball ready. ${pkg.entryCount} files, ${pkg.size} bytes.`);
