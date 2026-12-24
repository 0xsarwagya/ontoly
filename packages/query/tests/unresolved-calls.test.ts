import { describe, expect, it } from "vitest";
import { createSoftwareGraph, type JsonObject, type SoftwareGraph } from "@0xsarwagya/ontoly-core";
import { createQueryEngine, createUnresolvedCallReport } from "../src/index";

const CREATE = "fn:server/pipeline/create.go:Create";
const CANCEL = "fn:server/pipeline/cancel.go:Cancel";
const RESTART = "method:server/pipeline/queue.go:Queue.Restart";

function reportOn(nodeId: string) {
  const query = createQueryEngine(pipelineGraph());
  return createUnresolvedCallReport(query, query.findNode(nodeId)!);
}

describe("unresolved calls", () => {
  it("lists the calls named like the function, source files before tests", () => {
    expect(reportOn(CREATE)?.sites).toEqual([
      { file: "server/api/hook.go", line: 238, callee: "pipeline.Create", isTest: false },
      { file: "server/api/pipeline.go", line: 81, callee: "pipeline.Create", isTest: false },
      { file: "e2e/cancel_test.go", line: 61, callee: "pipeline.Create", isTest: true },
    ]);
  });

  it("warns with the count when calls match", () => {
    expect(reportOn(CREATE)?.warning).toBe(
      "3 unresolved calls named Create (1 in tests); search the source before relying on this.",
    );
  });

  it("matches a method by its own name, on receivers of unknown type too", () => {
    expect(reportOn(RESTART)?.sites).toEqual([
      { file: "server/api/pipeline.go", line: 90, callee: "queue().Restart", isTest: false },
    ]);
  });

  it("does not match a name that only ends the same way", () => {
    expect(reportOn(CANCEL)?.total).toBe(0);
  });

  it("does not read an empty result as proof that the function is unused", () => {
    expect(reportOn(CANCEL)?.warning).toBe(
      "No caller of Cancel was found, which does not prove that it is unused; search the source before relying on this.",
    );
  });

  it("has no warning when a caller is known and no unresolved call matches", () => {
    expect(reportOn("fn:server/pipeline/create.go:parse")).toEqual({ name: "parse", total: 0, inTests: 0, sites: [] });
  });

  it("ignores calls in another language", () => {
    expect(reportOn("fn:web/src/create.ts:Create")?.total).toBe(0);
  });

  it("reports nothing on a node that cannot be called", () => {
    expect(reportOn("script:server/api/hook.go")).toBeUndefined();
  });

  it("caps the listed calls and keeps the total", () => {
    const query = createQueryEngine(pipelineGraph(Array.from({ length: 30 }, (_, line) => ({ line, callee: "x.Cancel" }))));
    const report = createUnresolvedCallReport(query, query.findNode(CANCEL)!);

    expect([report?.total, report?.sites.length]).toEqual([30, 20]);
  });
});

function pipelineGraph(extraPossible: JsonObject[] = []): SoftwareGraph {
  const goFile = (file: string, callSites: JsonObject) => ({
    id: `script:${file}`,
    type: "Script" as const,
    name: file,
    file,
    metadata: { language: "go", callSites: { candidates: 0, resolved: 0, unresolved: [], ...callSites } },
  });
  const goCallable = (id: string, name: string) => ({
    id,
    type: id.startsWith("fn:") ? "Function" as const : "Method" as const,
    name,
    file: id.split(":")[1]!,
    metadata: { language: "go" },
  });

  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo" },
    nodes: [
      goCallable(CREATE, "Create"),
      goCallable(CANCEL, "Cancel"),
      goCallable(RESTART, "Queue.Restart"),
      goCallable("fn:server/pipeline/create.go:parse", "parse"),
      { id: "fn:web/src/create.ts:Create", type: "Function", name: "Create", file: "web/src/create.ts", metadata: { language: "typescript" } },
      goFile("e2e/cancel_test.go", { unresolved: [{ line: 61, callee: "pipeline.Create" }] }),
      goFile("server/api/hook.go", { unresolved: [{ line: 238, callee: "pipeline.Create" }, { line: 240, callee: "pipeline.TryCancel" }] }),
      goFile("server/api/pipeline.go", {
        unresolved: [{ line: 81, callee: "pipeline.Create" }],
        possible: [{ line: 90, callee: "queue().Restart" }, ...extraPossible],
      }),
    ],
    edges: [{ id: "edge:parse", type: "CALLS", from: CREATE, to: "fn:server/pipeline/create.go:parse" }],
    fileCount: 5,
  });
}
