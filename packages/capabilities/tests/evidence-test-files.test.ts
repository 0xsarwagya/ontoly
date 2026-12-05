import { describe, expect, it } from "vitest";
import { createSoftwareGraph, type SoftwareGraphNode } from "@0xsarwagya/ontoly-core";
import { createCapabilityEngine } from "../src/index";

describe("test files in evidence packs", () => {
  it("puts a source function before a test function of the same name", () => {
    const graph = createSoftwareGraph({
      repository: { root: "/repo", name: "repo" },
      nodes: ["src/device/bundle.ts", "src/device/bundle.spec.ts"].map((file): SoftwareGraphNode => ({
        id: `fn:${file}:buildDeviceBundle`,
        type: "Function",
        name: "buildDeviceBundle",
        file,
      })),
      edges: [],
    });
    const pack = createCapabilityEngine(graph).execute("EvidencePack", { query: "build device bundle" }).statistics
      .evidencePack as { readonly stableIds: readonly string[] };

    expect(pack.stableIds[0]).toBe("fn:src/device/bundle.ts:buildDeviceBundle");
  });
});
