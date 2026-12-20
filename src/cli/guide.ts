import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensure } from "../runtime/validation.js";
import { root } from "./compiler.js";
export function guide(topic?: string) {
  const full = readFileSync(join(root, "docs/sdk.md"), "utf8");
  const sections = full
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const heading = section.split("\n")[0].trim();
      return {
        topic: heading.toLowerCase().split(/\s+/)[0],
        heading,
        docs: "## " + section.trimEnd(),
      };
    });
  const topics = sections.map((s) => s.topic);
  if (topic === "topics") return { topics, headings: sections.map((s) => s.heading) };
  const docs = topic ? sections.find((s) => s.topic === topic.toLowerCase())?.docs : full;
  ensure(docs, "Choose a topic from " + topics.join(", ") + ".");
  return { docs };
}
