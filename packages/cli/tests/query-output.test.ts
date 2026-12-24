import { describe, expect, it } from "vitest";
import { createSoftwareGraph, type JsonObject } from "@0xsarwagya/ontoly-core";
import { createQueryEngine } from "@0xsarwagya/ontoly-query";
import { executeQueryOperation, formatQueryResult } from "../src/cli";

const CALLERS = {
  callers: [
    { id: "method:src/device.service.ts:DeviceService.assign", type: "Method", file: "src/device.service.ts" },
    { id: "fn:qa/harness/assign.mjs:runAssign", type: "Function", file: "qa/harness/assign.mjs" },
  ],
};

describe("query output", () => {
  it("labels a caller from a configured test path as a test", () => {
    expect(formatQueryResult("callers", CALLERS, ["qa"])).toContain("Function fn:qa/harness/assign.mjs:runAssign (test)");
  });

  it("leaves a caller from a source file unlabelled", () => {
    expect(formatQueryResult("callers", CALLERS, ["qa"]).split("\n")[0]).toBe("Method method:src/device.service.ts:DeviceService.assign");
  });
});

const DIGEST_FILE = "libs/steps/src/digest.ts";
const UNRESOLVED_CALL = { line: 41, callee: "isActionStep" };

function runQuery(operation: string, unresolved: JsonObject[]): JsonObject {
  const graph = createSoftwareGraph({
    repository: { root: "/repo", name: "repo" },
    nodes: [
      { id: `fn:${DIGEST_FILE}:isActionStep`, type: "Function", name: "isActionStep", file: DIGEST_FILE, metadata: { language: "typescript" } },
      {
        id: "mod:src/cancel.ts",
        type: "Module",
        name: "src/cancel.ts",
        file: "src/cancel.ts",
        metadata: { language: "typescript", callSites: { candidates: unresolved.length, resolved: 0, unresolved } },
      },
    ],
    edges: [],
    fileCount: 2,
  });
  return executeQueryOperation(createQueryEngine(graph), operation, "isActionStep", 3);
}

describe("unresolved calls in query output", () => {
  it.each(["callers", "dependents", "related", "impact"])("reports a matching call in the JSON of query %s", (operation) => {
    expect(runQuery(operation, [UNRESOLVED_CALL]).unresolvedCalls).toEqual({
      name: "isActionStep",
      total: 1,
      inTests: 0,
      sites: [{ file: "src/cancel.ts", ...UNRESOLVED_CALL, isTest: false }],
      warning: "1 unresolved call named isActionStep; search the source before relying on this.",
    });
  });

  it("keeps the existing JSON fields of query callers", () => {
    expect(runQuery("callers", [UNRESOLVED_CALL])).toMatchObject({ node: { name: "isActionStep" }, callers: [] });
  });

  it("prints the matching call below an empty result", () => {
    expect(formatQueryResult("callers", runQuery("callers", [UNRESOLVED_CALL]), undefined)).toBe([
      "No callers found",
      "",
      "Warning: 1 unresolved call named isActionStep; search the source before relying on this.",
      "  src/cancel.ts:41 isActionStep",
    ].join("\n"));
  });

  it("says that an empty result without unresolved calls proves nothing", () => {
    expect(formatQueryResult("callers", runQuery("callers", []), undefined)).toContain("does not prove that it is unused");
  });

  it("says that callers may not be recorded for a target that is not a function", () => {
    const graph = createSoftwareGraph({
      repository: { root: "/repo", name: "repo" },
      nodes: [{ id: "import:src/use.ts:./lib", type: "Import", name: "./lib", file: "src/use.ts" }],
      edges: [],
      fileCount: 1,
    });
    const result = executeQueryOperation(createQueryEngine(graph), "callers", "import:src/use.ts:./lib", 3);

    expect(formatQueryResult("callers", result, undefined)).toContain("Warning: The target resolved to Import ./lib");
  });

  it("adds nothing to a result without a report", () => {
    expect(formatQueryResult("callers", CALLERS, undefined).split("\n")).toHaveLength(2);
  });
});
