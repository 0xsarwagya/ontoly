import { describe, expect, it } from "vitest";
import { createEdgeId, createSoftwareGraph, type SoftwareGraphNode } from "@0xsarwagya/ontoly-core";
import { createMcpRuntime, McpCapabilityError, MCP_CAPABILITIES } from "../src/index";

describe("mcp capabilities", () => {
  it("discovers deterministic capabilities with schemas and examples", () => {
    const runtime = createMcpRuntime(graph());

    expect(runtime.capabilities.map((capability) => capability.name).sort()).toEqual([...MCP_CAPABILITIES].sort());
    expect(runtime.capabilities.every((capability) => capability.version && capability.inputSchema && capability.outputSchema)).toBe(true);
    expect(runtime.capabilities.every((capability) => capability.examples.length > 0)).toBe(true);
  });

  it("executes query-backed capabilities without exposing raw graph access", () => {
    const runtime = createMcpRuntime(graph());

    const functions = runtime.execute({
      capability: "FindFunction",
      input: { query: "main" },
    }).result;
    expect(functions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "fn:src/index.ts:main" }),
      expect.objectContaining({ id: "fn:src/other.ts:main" }),
    ]));
    expect(functions).toHaveLength(2);
    expect(runtime.execute({
      capability: "TraceExecution",
      input: { id: "fn:src/index.ts:main" },
    }).result).toMatchObject({
      order: ["fn:src/index.ts:main", "fn:src/service.ts:load"],
    });
    expect(runtime.execute({
      capability: "TraceExecution",
      input: { id: "fn:src/index.ts:main" },
    })).toMatchObject({
      provenance: {
        source: "Ontoly Software Graph",
        capability: "TraceExecution",
        graphHash: expect.any(String),
      },
      confidence: {
        level: "high",
      },
    });
    expect(runtime.execute({
      capability: "GraphStatistics",
      input: {},
    }).result).toMatchObject({
      nodeCount: 4,
      edgeCount: 2,
    });
    expect(runtime.execute({
      capability: "ExplainArchitecture",
      input: {},
    }).result).toMatchObject({
      repository: "repo",
    });
	    expect(runtime.execute({
	      capability: "ImpactAnalysis",
	      input: { id: "fn:src/service.ts:load" },
	    }).result).toMatchObject({
	      summary: expect.stringContaining("load"),
	      affectedNodes: {
	        Language: expect.arrayContaining([
	          expect.objectContaining({ id: "fn:src/index.ts:main" }),
	          expect.objectContaining({ id: "fn:src/service.ts:load" }),
	        ]),
	        Modules: [expect.objectContaining({ id: "pkg:external-sdk" })],
	      },
	      confidence: expect.objectContaining({ level: "high" }),
	      graph: expect.objectContaining({ source: "Ontoly Software Graph" }),
	    });
	  });

  it("rejects missing required input before execution", () => {
    const runtime = createMcpRuntime(graph());

    expect(() => runtime.execute({
      capability: "ImpactAnalysis",
      input: {},
    })).toThrow(McpCapabilityError);
    expect(() => runtime.execute({
      capability: "ImpactAnalysis",
      input: {},
    })).toThrow(/requires a non-empty "id"/);
  });

  it("rejects ambiguous node names instead of silently choosing one", () => {
    const runtime = createMcpRuntime(graph());

    expect(() => runtime.execute({
      capability: "FindDependencies",
      input: { id: "main" },
    })).toThrow(/matched \d+ nodes/);
  });

  it("validates capability-specific node types", () => {
    const runtime = createMcpRuntime(graph());

    expect(() => runtime.execute({
      capability: "InspectModule",
      input: { id: "fn:src/index.ts:main" },
    })).toThrow(/expected Module/);
  });

  it("returns NOT_FOUND diagnostics with low confidence for missing routes", () => {
    const runtime = createMcpRuntime(graph());
    const response = runtime.execute({
      capability: "TraceRequestLifecycle",
      input: { query: "GET:/missing" },
    });

    expect(response.result).toMatchObject({
      status: "NOT_FOUND",
      route: null,
      diagnostics: [expect.objectContaining({ code: "MCP_NOT_FOUND" })],
    });
    expect(response.confidence).toMatchObject({ level: "low", score: 0 });
  });
});

describe("mcp unresolved calls", () => {
  const runtime = createMcpRuntime(graph([
    {
      id: "mod:src/api.ts",
      type: "Module",
      name: "src/api.ts",
      file: "src/api.ts",
      metadata: { callSites: { candidates: 1, resolved: 0, unresolved: [{ line: 9, callee: "service.load" }, { line: 12, callee: "app.main" }] } },
    },
  ]));

  it.each(["InspectFunction", "FindDependents"] as const)("reports matching calls from %s", (capability) => {
    expect(runtime.execute({ capability, input: { id: "fn:src/service.ts:load" } })).toMatchObject({
      result: { unresolvedCalls: { total: 1, sites: [{ file: "src/api.ts", line: 9 }] } },
      confidence: { level: "medium" },
    });
  });

  it("lowers the envelope confidence of an impact analysis with matching calls", () => {
    expect(runtime.execute({ capability: "ImpactAnalysis", input: { id: "fn:src/service.ts:load" } }).confidence.level).toBe("medium");
  });

  it.each(["FindDeadCode", "FindUnusedFeature", "DeadCode"] as const)("lowers the envelope confidence of %s when nothing matches", (capability) => {
    expect(createMcpRuntime(graph()).execute({ capability }).confidence.level).toBe("medium");
  });

  it("marks unused-code candidates that an unresolved call may reach", () => {
    expect(runtime.execute({ capability: "FindDeadCode" }).result).toEqual([
      expect.objectContaining({ id: "fn:src/index.ts:main", unresolvedCallCount: 1 }),
      expect.objectContaining({ id: "fn:src/other.ts:main", unresolvedCallCount: 1 }),
    ]);
  });
});

function graph(extraNodes: readonly SoftwareGraphNode[] = []) {
  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo" },
    nodes: [
      ...extraNodes,
      { id: "fn:src/index.ts:main", type: "Function", name: "main", file: "src/index.ts" },
      { id: "fn:src/other.ts:main", type: "Function", name: "main", file: "src/other.ts" },
      { id: "fn:src/service.ts:load", type: "Function", name: "load", file: "src/service.ts" },
      { id: "pkg:external-sdk", type: "Package", name: "external-sdk", metadata: { external: true } },
    ],
    edges: [
      {
        id: createEdgeId("CALLS", "fn:src/index.ts:main", "fn:src/service.ts:load"),
        type: "CALLS",
        from: "fn:src/index.ts:main",
        to: "fn:src/service.ts:load",
      },
      {
        id: createEdgeId("DEPENDS_ON", "fn:src/service.ts:load", "pkg:external-sdk"),
        type: "DEPENDS_ON",
        from: "fn:src/service.ts:load",
        to: "pkg:external-sdk",
      },
    ],
    fileCount: 2,
  });
}
