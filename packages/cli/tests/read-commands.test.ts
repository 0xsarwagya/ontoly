import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const SPAWN_TIMEOUT_MS = 50_000;
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const SHARED_NAME_COUNT = 14;
const TIMEOUT_MS = 60_000;
const GRAPH_WITHOUT_METADATA = JSON.stringify({ repository: { root: ".", name: "shop" }, nodes: [], edges: [], diagnostics: [], indexes: {} });

const GRAPH_COMMANDS: readonly (readonly string[])[] = [
  ["query", "callers", "helper"],
  ["search", "helper"],
  ["find", "helper"],
  ["locate", "helper"],
  ["inspect", "helper"],
  ["trace", "helper"],
  ["impact", "helper"],
  ["evidence", "helper"],
  ["explain", "helper"],
  ["implementation-plan", "helper"],
  ["request-trace", "GET /helper"],
  ["risk", "helper"],
  ["profile", "impact", "helper"],
  ["health"],
  ["repository-summary"],
  ["coverage"],
  ["report"],
  ["graph"],
  ["stats"],
  ["architecture"],
  ["frameworks"],
  ["export", "exported.json"],
  ["hotspots"],
  ["history", "build"],
  ["semantics", "build"],
  ["enhancer", "run"],
];

function createRepository(files: Readonly<Record<string, string>>): string {
  const directory = mkdtempSync(join(tmpdir(), "ontoly-read-commands-"));
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(directory, name), contents);
  }
  return directory;
}

function runCli(cwd: string, args: readonly string[], input = ""): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
}

function nameCommand(args: readonly string[]): { readonly name: string; readonly args: readonly string[] } {
  return { name: args.join(" "), args };
}

// Needs a build, which CI runs before the tests.
describe.skipIf(!existsSync(cli))("read commands without a graph", () => {
  let repository = "";

  beforeAll(() => {
    repository = createRepository({ "index.ts": "export function helper(): string {\n  return \"ok\";\n}\n" });
  });

  it.each(GRAPH_COMMANDS.map(nameCommand))("fails instead of building one: ontoly $name", ({ args }) => {
    const result = runCli(repository, [...args, "--json"]);

    expect([result.status, JSON.parse(result.stdout)]).toMatchObject([
      1,
      { error: { code: "ONTOLY2002", suggestion: expect.stringContaining("ontoly build .") }, schemaVersion: "1.0.0" },
    ]);
  }, TIMEOUT_MS);

  it("names ontoly build in the text output", () => {
    expect(runCli(repository, ["query", "callers", "helper"]).stderr).toContain("Run ontoly build . first");
  });

  it("names the directory it was told to read", () => {
    expect(runCli(repository, ["query", "callers", "helper", "--output", "graphs"]).stderr).toContain("ontoly build . --output graphs");
  });

  it("quotes a path with spaces in the command to run", () => {
    expect(runCli(repository, ["stats", "--output", "my graphs"]).stderr).toMatch(/ontoly build \. --output (['"])my graphs\1 first/);
  });

  it("leaves nothing behind", () => {
    expect(["ontoly-output", ".ontoly", "exported.json"].filter((path) => existsSync(join(repository, path)))).toEqual([]);
  });

  it.each(["{", "{}", "[]", "null", GRAPH_WITHOUT_METADATA])("says that a graph file holding %s needs a new build", (contents) => {
    const corrupt = createRepository({ "SoftwareGraph.json": contents });

    expect(JSON.parse(runCli(corrupt, ["stats", "--output", ".", "--json"]).stdout).error.code).toBe("ONTOLY2003");
  });

  it("says so for an incomplete graph file given to ontoly diff", () => {
    const incomplete = createRepository({ "graph.json": GRAPH_WITHOUT_METADATA });

    expect(JSON.parse(runCli(incomplete, ["diff", "graph.json", "graph.json", "--json"]).stdout).error.code).toBe("ONTOLY2003");
  });

  it("still lets ontoly mcp build one at start", () => {
    const result = runCli(repository, ["mcp"], "{\"capability\":\"GraphStatistics\"}\n");

    expect(JSON.parse(result.stdout).capability).toBe("GraphStatistics");
  }, TIMEOUT_MS);
});

describe.skipIf(!existsSync(cli))("read commands on an ambiguous name", () => {
  let repository = "";

  beforeAll(() => {
    const files = Array.from({ length: SHARED_NAME_COUNT }, (_, index) => {
      const name = `module-${String(index).padStart(2, "0")}.ts`;
      return [name, "export function create(): number {\n  return 1;\n}\n"] as const;
    });
    const caller = "import { create } from \"./module-13\";\nexport function run(): number {\n  return create();\n}\n";
    repository = createRepository({ ...Object.fromEntries(files), "caller.ts": caller });
    runCli(repository, ["build", ".", "--no-html"]);
  }, TIMEOUT_MS);

  it.each([
    ["query", "callers", "create"],
    ["inspect", "create"],
    ["trace", "create"],
  ].map(nameCommand))("lists ten candidates and the total: ontoly $name", ({ args }) => {
    const { error } = JSON.parse(runCli(repository, [...args, "--json"]).stdout);

    expect([error.code, error.candidateCount, error.candidates.length]).toEqual(["ONTOLY1003", SHARED_NAME_COUNT, 10]);
  });

  it("puts the most connected candidate first", () => {
    const { error } = JSON.parse(runCli(repository, ["query", "callers", "create", "--json"]).stdout);

    expect(error.candidates[0].id).toBe("fn:module-13.ts:create");
  });

  it("says in text how many matched and how to narrow the name", () => {
    expect(runCli(repository, ["query", "callers", "create"]).stderr)
      .toMatch(/The 10 most likely of 14 stable ids: fn:module-13\.ts:create,.*\n.*ontoly inspect <file>/);
  });

  it("caps the candidates of ontoly impact", () => {
    const result = JSON.parse(runCli(repository, ["impact", "create", "--json"]).stdout);

    expect([result.evidence[0].nodes.length, result.statistics.candidateCount]).toEqual([10, SHARED_NAME_COUNT]);
  });

  it("caps the candidates of an MCP tool", () => {
    const request = "{\"capability\":\"FindDependencies\",\"input\":{\"id\":\"create\"}}\n";
    const { error } = JSON.parse(runCli(repository, ["mcp"], request).stdout);

    // An MCP target also matches the export statement of each function.
    expect([error.expectedSchema.candidates.length, error.expectedSchema.candidateCount]).toEqual([10, SHARED_NAME_COUNT * 2]);
  });
});

describe.skipIf(!existsSync(cli))("commands that write their own artifacts", () => {
  let repository = "";

  beforeAll(() => {
    repository = createRepository({ "index.ts": "export const first = 1;\n" });
    runCli(repository, ["build", ".", "--no-html"]);
    writeFileSync(join(repository, "index.ts"), "export const second = 2;\n");
  }, TIMEOUT_MS);

  it.each([
    ["semantics", "build"],
    ["history", "build"],
    ["enhancer", "run"],
  ].map(nameCommand))("warn about a stale graph: ontoly $name", ({ args }) => {
    expect(runCli(repository, [...args, "--output", "artifacts"]).stderr).toMatch(/stale/i);
  }, TIMEOUT_MS);
});
