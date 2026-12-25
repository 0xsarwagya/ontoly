import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SPAWN_TIMEOUT_MS = 50_000;
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function repositoryWithOneFunction(): string {
  const directory = mkdtempSync(join(tmpdir(), "ontoly-cli-io-"));
  writeFileSync(join(directory, "index.ts"), "export function helper(): string {\n  return \"ok\";\n}\n");
  return directory;
}

function runCli(args: readonly string[], input = ""): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [cli, ...args], { cwd: repositoryWithOneFunction(), input, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
}

// Needs a build, which CI runs before the tests.
describe.skipIf(!existsSync(cli))("CLI input handling", () => {
  it("keeps the argument after a boolean flag as the query", () => {
    const cwd = repositoryWithOneFunction();
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    const result = spawnSync(process.execPath, [cli, "search", "--json", "helper"], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    expect(JSON.parse(String(result.stdout)).query).toBe("helper");
  });

  it("reads the semantics inspect query from the first argument, not as the root", () => {
    const cwd = repositoryWithOneFunction();
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
    spawnSync(process.execPath, [cli, "semantics", "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    const result = spawnSync(process.execPath, [cli, "semantics", "inspect", "helper", "--json"], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    expect(JSON.parse(String(result.stdout)).query).toBe("helper");
  });

  it("reports a graph built before its sources changed as stale", () => {
    const cwd = repositoryWithOneFunction();
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
    writeFileSync(join(cwd, "index.ts"), "export function helper(): string {\n  return \"changed\";\n}\n");

    const result = spawnSync(process.execPath, [cli, "query", "find", "helper", "--json"], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });

    expect(JSON.parse(String(result.stdout)).graphFreshness).toMatchObject({ isStale: true, changedFiles: 1 });
  });

  it("re-checks graph freshness on each MCP request", async () => {
    const cwd = repositoryWithOneFunction();
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
    const server = spawn(process.execPath, [cli, "mcp"], { cwd });
    const responses = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const requestIsStale = async (): Promise<unknown> => {
      server.stdin.write("{\"capability\":\"GraphStatistics\"}\n");
      return JSON.parse(String((await responses.next()).value)).graphFreshness.isStale;
    };

    const beforeEdit = await requestIsStale();
    writeFileSync(join(cwd, "index.ts"), "export function helper(): string {\n  return \"changed\";\n}\n");
    const afterEdit = await requestIsStale();
    server.stdin.end();

    expect([beforeEdit, afterEdit]).toEqual([false, true]);
  });

  it("answers MCP requests from the graph that ontoly build rewrote under it", async () => {
    const cwd = repositoryWithOneFunction();
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
    const server = spawn(process.execPath, [cli, "mcp"], { cwd });
    const responses = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const requestGraphHash = async (): Promise<unknown> => {
      server.stdin.write("{\"capability\":\"GraphStatistics\"}\n");
      return JSON.parse(String((await responses.next()).value)).provenance.graphHash;
    };

    const beforeRebuild = await requestGraphHash();
    writeFileSync(join(cwd, "index.ts"), "export function renamed(): string {\n  return \"ok\";\n}\n");
    spawnSync(process.execPath, [cli, "build", "."], { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
    const afterRebuild = await requestGraphHash();
    server.stdin.end();

    expect(afterRebuild).not.toBe(beforeRebuild);
  });

  it("answers an MCP request that has no trailing newline", () => {
    const result = runCli(["mcp"], "{\"capability\":\"GraphStatistics\"}");

    expect(JSON.parse(String(result.stdout)).capability).toBe("GraphStatistics");
  });

  it("speaks MCP JSON-RPC: initialize, tools/list and tools/call", () => {
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "GraphStatistics", arguments: {} } },
    ];
    const result = runCli(["mcp"], messages.map((message) => JSON.stringify(message)).join("\n"));
    const [initialize, toolList, toolCall] = String(result.stdout).trim().split("\n").map((line) => JSON.parse(line));

    expect({
      protocolVersion: initialize.result.protocolVersion,
      listsGraphStatistics: toolList.result.tools.some((tool: { readonly name: string }) => tool.name === "GraphStatistics"),
      calledCapability: JSON.parse(toolCall.result.content[0].text).capability,
    }).toEqual({ protocolVersion: "2025-06-18", listsGraphStatistics: true, calledCapability: "GraphStatistics" });
  });
});
