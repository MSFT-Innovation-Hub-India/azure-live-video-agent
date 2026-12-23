import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const files = [
  ...new Set(
    execFileSync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        "*.md",
      ],
      { cwd: root, encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean),
  ),
];

function prose(file: string): string {
  return readFileSync(file, "utf8")
    .replaceAll("\r\n", "\n")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, "");
}

function headings(file: string): Set<string> {
  const anchors = new Set<string>();
  for (const [, heading] of prose(file).matchAll(/^#{1,6}\s+(.+)$/gm)) {
    if (!heading) continue;
    const base = heading
      .toLowerCase()
      .replace(/\s+#+\s*$/, "")
      .trim()
      .replace(/<[^>]*>/g, "")
      .replace(/[^\p{L}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    let anchor = base;
    for (let suffix = 1; anchors.has(anchor); suffix++) {
      anchor = `${base}-${suffix}`;
    }
    anchors.add(anchor);
  }
  return anchors;
}

it.each(files)("resolves local inline Markdown links in %s", (file) => {
  const source = resolve(root, file);
  const errors: string[] = [];
  for (const [, href] of prose(source).matchAll(/\]\(([^)\r\n]+)\)/g)) {
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
    const [destination = "", fragment] = href.split("#");
    const path = decodeURIComponent(destination.split("?")[0] ?? "");
    const target = path
      ? resolve(
          path.startsWith("/") ? root : dirname(source),
          path.startsWith("/") ? path.slice(1) : path,
        )
      : source;
    if (!existsSync(target)) {
      errors.push(`${href}: missing target`);
    } else if (fragment && target.endsWith(".md")) {
      if (!headings(target).has(decodeURIComponent(fragment))) {
        errors.push(`${href}: missing heading`);
      }
    }
  }
  expect(errors, `Broken links in ${file}`).toEqual([]);
});
