#!/usr/bin/env node
// Sets one version everywhere and tags it:  node tools/release.mjs 0.2.0
//   Cargo.toml [workspace.package] version, package.json (root + apps/client),
//   apps/client/src-tauri/tauri.conf.json, Cargo.lock.
// Commits "Release vX.Y.Z" (if anything changed) and creates the annotated tag
// vX.Y.Z. Pushing the tag builds the installers and replaces the GitHub release.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version ?? "")) {
  console.error("usage: node tools/release.mjs <major.minor.patch>");
  process.exit(1);
}
const tag = `v${version}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

if (git("status", "--porcelain")) {
  console.error("Working tree has uncommitted changes; commit or stash them first.");
  process.exit(1);
}
if (git("tag", "--list", tag)) {
  console.error(`Tag ${tag} already exists.`);
  process.exit(1);
}

const files = [];
const edit = (path, fn) => {
  const before = readFileSync(path, "utf8");
  const after = fn(before);
  if (after !== before) {
    writeFileSync(path, after);
    files.push(path);
  }
};

edit("Cargo.toml", (s) => s.replace(/(\[workspace\.package\][^[]*?\nversion = )"[^"]*"/, `$1"${version}"`));
for (const path of ["package.json", "apps/client/package.json", "apps/client/src-tauri/tauri.conf.json"]) {
  edit(path, (s) => {
    const json = JSON.parse(s);
    json.version = version;
    return JSON.stringify(json, null, 2) + "\n";
  });
}
// Refresh the workspace crates' versions in Cargo.lock.
execFileSync("cargo", ["update", "--workspace", "--offline"], { stdio: "inherit" });
if (git("status", "--porcelain", "Cargo.lock")) files.push("Cargo.lock");

if (files.length) {
  git("add", ...files);
  git("commit", "-m", `Release ${tag}`);
  console.log(`Updated ${files.join(", ")}`);
} else {
  console.log(`Everything is already at ${version}.`);
}
git("tag", "-a", tag, "-m", `Platlot ${tag}`);
console.log(`Tagged ${tag}. Publish with:  git push origin HEAD ${tag}`);
