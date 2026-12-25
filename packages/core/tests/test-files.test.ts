import { describe, expect, it } from "vitest";
import {
  createSemanticIndex,
  createSoftwareGraph,
  findConcept,
  isTestFile,
  isTestQuery,
  type SoftwareGraph,
  type SoftwareGraphNode,
} from "../src/index";

describe("isTestFile", () => {
  it("recognizes a spec file by its name", () => {
    expect(isTestFile("src/device/bundle.spec.ts")).toBe(true);
  });

  it("recognizes a file under a tests directory", () => {
    expect(isTestFile("packages/core/tests/graph.ts")).toBe(true);
  });

  it("recognizes a Go test file", () => {
    expect(isTestFile("server/api/routes_test.go")).toBe(true);
  });

  it("leaves a Go file whose name only contains test", () => {
    expect(isTestFile("server/api/latest.go")).toBe(false);
  });

  it("leaves a source file whose name only contains spec", () => {
    expect(isTestFile("src/openapi-spec.ts")).toBe(false);
  });

  it("leaves a node without a file", () => {
    expect(isTestFile(undefined)).toBe(false);
  });

  it("recognizes a file under a configured directory name", () => {
    expect(isTestFile("qa/harness/run.mjs", ["qa"])).toBe(true);
  });

  it("matches a configured directory name with a trailing slash", () => {
    expect(isTestFile("tools/qa/run.mjs", ["qa/"])).toBe(true);
  });

  it("matches a configured path only as that subtree", () => {
    expect(isTestFile("apps/api/e2e/login.ts", ["apps/web/e2e"])).toBe(false);
  });
});

describe("isTestQuery", () => {
  it("treats a spec file name as a request for tests", () => {
    expect(isTestQuery("device.service.spec.ts")).toBe(true);
  });

  it("treats the word tests as a request for tests", () => {
    expect(isTestQuery("device bundle tests")).toBe(true);
  });

  it("leaves a query that only contains test inside a word", () => {
    expect(isTestQuery("latest device readings")).toBe(false);
  });
});

describe("test files in search", () => {
  it("ranks a source function above a test function of the same name", () => {
    const graph = graphWith(["src/device/bundle.ts", "src/device/bundle.spec.ts"]);

    expect(topFile(graph, "build device bundle")).toBe("src/device/bundle.ts");
  });

  it("ranks a source function above one under a configured test path", () => {
    const graph = graphWith(["src/device/bundle.ts", "qa/device/bundle.mjs"], ["qa"]);

    expect(topFile(graph, "build device bundle")).toBe("src/device/bundle.ts");
  });

  it("ranks a source function first among exact identifier matches", () => {
    const graph = graphWith(["src/device/bundle.spec.ts", "src/device/bundle.ts"]);

    expect(topFile(graph, "buildDeviceBundle")).toBe("src/device/bundle.ts");
  });

  it("does not demote a test when the query asks for tests", () => {
    const index = createSemanticIndex(graphWith(["src/device/bundle.spec.ts"]));
    const factors = findConcept(index, "build device bundle spec").candidates[0]?.reasons.map((reason) => reason.factor);

    expect(factors).not.toContain("test-file-demotion");
  });

  it("flags entries under a configured test path in the index", () => {
    const index = createSemanticIndex(graphWith(["qa/device/bundle.mjs"], ["qa"]));

    expect(index.entries[0]?.isTest).toBe(true);
  });
});

function graphWith(files: readonly string[], testPaths?: readonly string[]): SoftwareGraph {
  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo", testPaths },
    nodes: files.map((file): SoftwareGraphNode => ({
      id: `fn:${file}:buildDeviceBundle`,
      type: "Function",
      name: "buildDeviceBundle",
      file,
    })),
    edges: [],
  });
}

function topFile(graph: SoftwareGraph, query: string): string | undefined {
  return findConcept(createSemanticIndex(graph), query).candidates[0]?.entry.filePath;
}
