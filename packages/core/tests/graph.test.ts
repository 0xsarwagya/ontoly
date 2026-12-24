import { describe, expect, it } from "vitest";
import {
  compareCodeUnits,
  createEdgeId,
  createNodeId,
  createSoftwareGraph,
  stableHash,
  stableHashValue,
  stableStringify,
} from "../src/index";

const EDGES_THAT_COLLIDED_IN_32_BITS = [
  { type: "CALLS", from: "fn:src/caller547101.ts:run", to: "fn:src/target.ts:handle" },
  { type: "CALLS", from: "fn:src/caller1001400.ts:run", to: "fn:src/target.ts:handle" },
] as const;

describe("stable hash of a value", () => {
  it.each([
    ["a primitive", "text"],
    ["an empty object", {}],
    ["nested arrays and objects", { b: [1, { d: [2, [3, { e: null }]], c: "x" }], a: { z: { y: { x: 1 } }, w: [] } }],
    ["undefined members", { a: undefined, b: [undefined, 1], c: { d: undefined, e: 2 } }],
    ["text outside ASCII", ["é", "\u{1F600}", "\n"]],
  ])("matches the hash of the whole document for %s", (_case, value) => {
    expect(stableHashValue(value)).toBe(stableHash(stableStringify(value)));
  });
});

describe("software graph core", () => {
  it("creates stable IDs and deterministic graph hashes", () => {
    const functionId = createNodeId({ type: "Function", file: "src/login.ts", name: "login" });
    const modelId = createNodeId({ type: "Model", name: "User" });
    const edgeId = createEdgeId("RETURNS", functionId, modelId);

    const graph = createSoftwareGraph({
      repository: { root: "/repo", name: "repo" },
      nodes: [
        { id: modelId, type: "Model", name: "User" },
        { id: functionId, type: "Function", name: "login", file: "src/login.ts" },
      ],
      edges: [{ id: edgeId, type: "RETURNS", from: functionId, to: modelId }],
      fileCount: 1,
    });

    const graphAgain = createSoftwareGraph({
      repository: { root: "/repo", name: "repo" },
      nodes: [
        { id: functionId, type: "Function", name: "login", file: "src/login.ts" },
        { id: modelId, type: "Model", name: "User" },
      ],
      edges: [{ id: edgeId, type: "RETURNS", from: functionId, to: modelId }],
      fileCount: 1,
    });

    expect(functionId).toBe("fn:src/login.ts:login");
    expect(createNodeId({ type: "Import", file: "src/login.ts", name: "./auth" })).toBe(
      "import:src/login.ts:./auth",
    );
    expect(createNodeId({ type: "Export", file: "src/login.ts", name: "login" })).toBe(
      "export:src/login.ts:login",
    );
    expect(graph.metadata.deterministicHash).toBe(graphAgain.metadata.deterministicHash);
    expect(graph.nodes.map((node) => node.id)).toEqual([functionId, modelId].sort());
  });

  it("serializes like the previous stableStringify, edge cases included", () => {
    // The implementation before key orders were cached per shape; graph and index hashes depend on its output.
    const previous = (value: unknown): string => {
      if (value === null || typeof value !== "object") {
        return JSON.stringify(value);
      }
      if (Array.isArray(value)) {
        return `[${value.map((item) => previous(item)).join(",")}]`;
      }
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entryValue]) => entryValue !== undefined)
        .sort(([left], [right]) => compareCodeUnits(left, right));
      return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${previous(entryValue)}`).join(",")}}`;
    };
    const sparse: unknown[] = [1];
    sparse[3] = "x";
    const samples: unknown[] = [
      { b: 1, a: [undefined, () => 1, Symbol("s"), null, -0, Number.NaN], c: undefined, "a\u0000b": 2 },
      { a: 1, b: { y: [sparse], x: "\u2028\"" }, B: true, _: "", "10": 0, "2": 0, ä: 1, z: () => 1 },
      [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }, { "a\u0000b": 1 }, new Date(0)],
      "text",
      7,
    ];
    for (const sample of samples) {
      expect(stableStringify(sample)).toBe(previous(sample));
      expect(stableStringify(sample)).toBe(previous(sample));
    }
  });

  it("hashes with FNV-1a 64", () => {
    expect([stableHash(""), stableHash("a"), stableHash("foobar")]).toEqual([
      "cbf29ce484222325",
      "af63dc4c8601ec8c",
      "85944171f73967e8",
    ]);
  });

  it("gives distinct ids to edges whose 32-bit ids collided", () => {
    const ids = EDGES_THAT_COLLIDED_IN_32_BITS.map((edge) => createEdgeId(edge.type, edge.from, edge.to));

    expect(new Set(ids).size).toBe(2);
  });
});
