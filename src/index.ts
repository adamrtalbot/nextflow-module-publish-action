import { readFileSync } from "node:fs";
import * as core from "@actions/core";
import { baseCommit, changedFiles, discoverModules, filterChanged, filterKinds } from "./discover.ts";
import { message, Registry } from "./registry.ts";
import { isFailure, type Result, run } from "./run.ts";

async function main(): Promise<void> {
  const paths = core.getMultilineInput("path").filter(Boolean);
  const dryRun = core.getBooleanInput("dry-run");
  const changedOnly = core.getBooleanInput("changed-only");
  const token = core.getInput("token");
  if (token) core.setSecret(token);
  if (!dryRun && !token) throw new Error("No registry token. Set `token`, or keep `dry-run: true`.");

  const event = readEvent();
  const since = core.getInput("since");
  const base = changedOnly
    ? baseCommit(since, {
        name: process.env.GITHUB_EVENT_NAME ?? "",
        prBaseSha: event.pull_request?.base?.sha,
        pushBeforeSha: event.before,
      })
    : undefined;
  const [found, files] = await Promise.all([discoverModules(paths.length ? paths : ["."]), base ? changedFiles(base, Boolean(since)) : undefined]);
  const changed = files ? filterChanged(found, files) : found;
  if (base) core.info(`${changed.length} module(s) changed since ${base.slice(0, 7)}`);
  const kinds = core.getInput("kind").split(/[\s,]+/).filter(Boolean);
  const modules = kinds.length ? await filterKinds(changed, kinds) : changed;
  if (kinds.length) core.info(`${modules.length} module(s) of kind ${kinds.join(", ")}`);
  core.setOutput("modules", modules);
  core.info(`Selected ${modules.length} module(s)`);

  const results = await run({
    modules,
    registry: new Registry({ url: core.getInput("registry-url"), token }),
    defaults: {
      namespace: core.getInput("namespace"),
      version: core.getInput("version"),
      license: core.getInput("license"),
      generateReadme: core.getBooleanInput("generate-readme"),
    },
    dryRun,
    log: core.info,
  });

  await report(results, dryRun);
  const failures = results.filter(isFailure);
  if (failures.length) core.setFailed(`${failures.length} of ${results.length} module(s) failed`);
}

async function report(results: Result[], dryRun: boolean): Promise<void> {
  for (const r of results) {
    const ref = r.name ? `${r.name}@${r.version}` : r.path;
    core.info(`${r.status.padEnd(9)} ${ref} (${r.path})`);
    for (const message of r.messages) {
      if (isFailure(r)) core.error(message, { file: `${r.path}/meta.yml`, title: `${ref}: ${r.status}` });
      else core.warning(message, { file: `${r.path}/meta.yml` });
    }
  }
  core.setOutput("results", results.map(({ path, name, version, status, checksum }) => ({ path, name, version, status, checksum })));
  core.setOutput("published", results.filter((r) => r.status === "published").map((r) => `${r.name}@${r.version}`));

  const counts = Object.entries(Object.groupBy(results, (r) => r.status)).map(([status, rs]) => `${rs!.length} ${status}`);
  const rows = results
    .filter((r) => r.status !== "unchanged")
    // summary cells are raw HTML, and a registry error can be an HTML error page
    .map((r) => [escape(r.name) || "-", escape(r.version) || "-", `<code>${escape(r.path)}</code>`, r.status, r.messages.map(escape).join("<br>")]);
  core.summary.addHeading(`Nextflow modules${dryRun ? " (dry run)" : ""}`, 3).addRaw(counts.join(", ") || "No modules selected", true);
  if (rows.length) {
    core.summary.addTable([
      [
        { data: "Module", header: true },
        { data: "Version", header: true },
        { data: "Path", header: true },
        { data: "Status", header: true },
        { data: "Details", header: true },
      ],
      ...rows,
    ]);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await core.summary.write();
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function readEvent(): { before?: string; pull_request?: { base?: { sha?: string } } } {
  const path = process.env.GITHUB_EVENT_PATH;
  return path ? JSON.parse(readFileSync(path, "utf8")) : {};
}

main().catch((error: unknown) => core.setFailed(message(error)));
