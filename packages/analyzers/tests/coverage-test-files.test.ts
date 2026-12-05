import { describe, expect, it } from "vitest";
import { createEdgeId, createSoftwareGraph, type SoftwareGraph, type SoftwareGraphNode } from "@0xsarwagya/ontoly-core";
import { analyzeSemanticCoverage, formatCoverageHuman } from "../src/index";

describe("semantic coverage of test files", () => {
  it("leaves a controller class in a spec file out of the controller gaps", () => {
    const report = analyzeSemanticCoverage(graphWithControllerClasses(["src/users.controller.spec.ts"]));
    const controllers = report.metrics.find((metric) => metric.id === "controllers");

    expect(controllers?.missingEntities).toEqual([]);
  });

  it("leaves a controller class under a configured test path out of the controller gaps", () => {
    const report = analyzeSemanticCoverage(graphWithControllerClasses(["qa/fake.controller.ts"], ["qa"]));
    const controllers = report.metrics.find((metric) => metric.id === "controllers");

    expect(controllers?.missingEntities).toEqual([]);
  });

  it("still counts a controller class in a source file as a gap", () => {
    const report = analyzeSemanticCoverage(graphWithControllerClasses(["src/users.controller.ts"]));
    const controllers = report.metrics.find((metric) => metric.id === "controllers");

    expect(controllers?.missingEntities).toEqual(["class:src/users.controller.ts:UsersController"]);
  });

  it("counts each left-out test file once", () => {
    const report = analyzeSemanticCoverage(graphWithControllerClasses(["a.spec.ts", "a.spec.ts", "b.spec.ts"]));

    expect(report.excludedTestFileCount).toBe(2);
  });

  it("leaves out an environment variable that only test code reads", () => {
    const report = analyzeSemanticCoverage(graphWithEnvironmentReaders(["qa/run.mjs"], ["qa"]));
    const configuration = report.metrics.find((metric) => metric.id === "configuration");

    expect(configuration?.missingEntities).toEqual([]);
  });

  it("still counts an environment variable that nothing reads as a gap", () => {
    const report = analyzeSemanticCoverage(graphWithEnvironmentReaders([]));
    const configuration = report.metrics.find((metric) => metric.id === "configuration");

    expect(configuration?.missingEntities).toEqual(["env:BASE_URL"]);
  });

  it("says how many test files it left out", () => {
    const report = analyzeSemanticCoverage(graphWithControllerClasses(["a.spec.ts", "b.spec.ts"]));

    expect(formatCoverageHuman(report)).toContain("Test files left out ... 2");
  });
});

function graphWithEnvironmentReaders(files: readonly string[], testPaths?: readonly string[]): SoftwareGraph {
  const readers = files.map((file): SoftwareGraphNode => ({ id: `fn:${file}:run`, type: "Function", name: "run", file }));
  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo", testPaths },
    nodes: [...readers, { id: "env:BASE_URL", type: "EnvironmentVariable", name: "BASE_URL" }],
    edges: readers.map((reader) => ({ id: createEdgeId("READS", reader.id, "env:BASE_URL"), type: "READS", from: reader.id, to: "env:BASE_URL" })),
  });
}

function graphWithControllerClasses(files: readonly string[], testPaths?: readonly string[]): SoftwareGraph {
  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo", testPaths },
    nodes: files.map((file, position): SoftwareGraphNode => ({
      id: `class:${file}:UsersController${position === 0 ? "" : position}`,
      type: "Class",
      name: "UsersController",
      file,
    })),
    edges: [],
  });
}
