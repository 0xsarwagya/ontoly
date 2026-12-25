import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const SPAWN_TIMEOUT_MS = 50_000;
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
const GRAPH = join("ontoly-output", "SoftwareGraph.json");
const MCP_REQUEST = "{\"capability\":\"GraphStatistics\"}";
// Built once, so that read commands like `semantics inspect` don't depend on table order.
const ARTIFACT_BUILDS = [["build", "."], ["semantics", "build", "."], ["history", "build", "."]];

interface JsonCommandCase {
  readonly args: readonly string[];
  readonly input?: string;
}

// One case per code path that prints an object; array outputs are left bare by design.
const JSON_COMMANDS: readonly JsonCommandCase[] = [
  { args: ["version", "--json"] },
  { args: ["build", ".", "--json"] },
  { args: ["output", ".", "--json"] },
  { args: ["analyze", ".", "--json"] },
  { args: ["semantic", ".", "--json"] },
  { args: ["frameworks", ".", "--json"] },
  { args: ["inspect", "--json"] },
  { args: ["inspect", "helper", "--json"] },
  { args: ["graph", "--json"] },
  { args: ["trace", "helper", "--json"] },
  { args: ["diff", GRAPH, GRAPH, "--json"] },
  { args: ["stats", ".", "--json"] },
  { args: ["architecture", ".", "--json"] },
  { args: ["impact", "helper", "--json"] },
  { args: ["profile", "impact", "helper", "--json"] },
  { args: ["coverage", "--json"] },
  { args: ["report", "--json"] },
  { args: ["search", "helper", "--json"] },
  { args: ["query", "find", "helper", "--json"] },
  { args: ["doctor", ".", "--json"] },
  { args: ["skills", "list", "--json"] },
  { args: ["skills", "validate", "--json"] },
  { args: ["skills", "doctor", "--json"] },
  { args: ["enhancer", "list", "--json"] },
  { args: ["enhancer", "inspect", "semantics", "--json"] },
  { args: ["enhancer", "graph", "--json"] },
  { args: ["enhancer", "validate", "--json"] },
  { args: ["enhancer", "run", "--json"] },
  { args: ["semantics", "build", ".", "--json"] },
  { args: ["semantics", "inspect", "--json"] },
  { args: ["semantics", "inspect", "helper", "--root", ".", "--json"] },
  { args: ["semantics", "validate", "--json"] },
  { args: ["history", "build", ".", "--json"] },
  { args: ["history", "validate", "--json"] },
  { args: ["cochanges", "helper", "--json"] },
  { args: ["mcp"], input: MCP_REQUEST },
];

function createCommittedRepository(): string {
  const directory = mkdtempSync(join(tmpdir(), "ontoly-json-output-"));
  writeFileSync(join(directory, "index.ts"), "export function helper(): string {\n  return \"ok\";\n}\n");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Ontoly Test",
    GIT_AUTHOR_EMAIL: "test@ontoly.invalid",
    GIT_COMMITTER_NAME: "Ontoly Test",
    GIT_COMMITTER_EMAIL: "test@ontoly.invalid",
  };
  for (const args of [["init", "-q"], ["add", "."], ["commit", "-qm", "init"]]) {
    spawnSync("git", args, { cwd: directory, env, timeout: SPAWN_TIMEOUT_MS });
  }
  return directory;
}

// Needs a build, which CI runs before the tests.
describe.skipIf(!existsSync(cli))("JSON output", () => {
  const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
  let repository = "";

  beforeAll(() => {
    repository = createCommittedRepository();
    for (const args of ARTIFACT_BUILDS) {
      spawnSync(process.execPath, [cli, ...args], { cwd: repository, timeout: SPAWN_TIMEOUT_MS });
    }
  }, 60_000);

  it.each(JSON_COMMANDS)("stamps the version on ontoly $args", ({ args, input = "" }) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: repository, input, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    expect(JSON.parse(result.stdout)).toMatchObject({ ontolyVersion: version, schemaVersion: "1.0.0" });
  }, 60_000);
});
