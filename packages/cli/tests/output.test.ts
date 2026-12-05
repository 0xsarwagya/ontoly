import { access, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getGraphArtifactPaths } from "@0xsarwagya/ontoly-cache";
import { createEdgeId, createSoftwareGraph, type SoftwareGraph } from "@0xsarwagya/ontoly-core";
import { describe, expect, it } from "vitest";
import { createOntolyOutputBundle } from "../src/output";

describe("ontoly output bundle", () => {
  it("respects absolute artifact output directories", () => {
    const directory = join("/", "tmp", "ontoly-output");
    const paths = getGraphArtifactPaths({
      root: "/repo",
      directory,
    });

    expect(paths.directory).toBe(directory);
    expect(paths.graph).toBe(join(directory, "SoftwareGraph.json"));
  });

  it("writes deterministic JSON, community, and HTML artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-test-"));
    const graph = createFixtureGraph(root);

    const bundle = await createOntolyOutputBundle({
      root,
      directory: "ontoly-output",
      graph,
      source: {
        kind: "remote",
        remote: "https://github.com/example/bundle-fixture.git",
      },
      includeHtml: true,
    });

    expect(bundle.directory).toBe(join(root, "ontoly-output"));
    expect(bundle.files).toContain("SoftwareGraph.json");
    expect(bundle.files).toContain("reports/architecture.json");
    expect(bundle.files).toContain("communities/communities.json");
    expect(bundle.files).toContain("communities/community-000.json");
    expect(bundle.files).toContain("html/graph.html");
    expect(bundle.files).toContain("html/architecture.html");
    expect(bundle.files).not.toContain("nodes/all.json");
    expect(bundle.files).not.toContain("relationships/all.json");
    expect(bundle.communities).toHaveLength(2);

    const manifest = JSON.parse(await readFile(join(bundle.directory, "manifest.json"), "utf8")) as {
      readonly version: string;
      readonly repository: { readonly source: string; readonly remote?: string };
      readonly graph: { readonly hash: string };
      readonly artifacts: { readonly html: readonly string[]; readonly communities: readonly string[] };
    };
    expect(manifest.version).toBe("3.0.0");
    expect(manifest.repository.source).toBe("remote");
    expect(manifest.repository.remote).toBe("https://github.com/example/bundle-fixture.git");
    expect(manifest.graph.hash).toBe(graph.metadata.deterministicHash);
    expect(manifest.artifacts.html).toEqual(["html/architecture.html", "html/graph.html"]);
    expect(manifest.artifacts.communities).toContain("communities/community-000.json");

    const community = JSON.parse(await readFile(join(bundle.directory, "communities/community-000.json"), "utf8")) as {
      readonly nodeCount: number;
      readonly nodeIds: readonly string[];
      readonly edgeIds: readonly string[];
      readonly nodes?: unknown;
    };
    expect(community.nodeCount).toBe(3);
    expect(community.nodeIds).toHaveLength(3);
    expect(community.edgeIds).toHaveLength(2);
    expect(community.nodes).toBeUndefined();
    const graphNodeIds = new Set(graph.nodes.map((node) => node.id));
    expect(community.nodeIds.every((id) => graphNodeIds.has(id))).toBe(true);
  });
});

function createFixtureGraph(root: string): SoftwareGraph {
  return createSoftwareGraph({
    repository: {
      root,
      name: "bundle-fixture",
      packageName: "bundle-fixture",
    },
    fileCount: 2,
    nodes: [
      { id: "workspace:bundle-fixture", type: "Workspace", name: "bundle-fixture" },
      { id: "mod:src/index.ts", type: "Module", name: "src/index.ts", file: "src/index.ts" },
      { id: "fn:src/index.ts:main", type: "Function", name: "main", file: "src/index.ts" },
      { id: "mod:src/isolated.ts", type: "Module", name: "src/isolated.ts", file: "src/isolated.ts" },
    ],
    edges: [
      {
        id: createEdgeId("CONTAINS", "workspace:bundle-fixture", "mod:src/index.ts"),
        type: "CONTAINS",
        from: "workspace:bundle-fixture",
        to: "mod:src/index.ts",
      },
      {
        id: createEdgeId("CONTAINS", "mod:src/index.ts", "fn:src/index.ts:main"),
        type: "CONTAINS",
        from: "mod:src/index.ts",
        to: "fn:src/index.ts:main",
      },
    ],
  });
}

async function writeFixtureBundle(root: string, sharedGraphPath?: string): Promise<string> {
  const bundle = await createOntolyOutputBundle({ root, graph: createFixtureGraph(root), includeHtml: false, sharedGraphPath });
  return bundle.directory;
}

async function isPresent(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

async function writeEarlierBundle(root: string, files: Record<string, string>): Promise<string> {
  const directory = join(root, "ontoly-output");
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(join(directory, file, ".."), { recursive: true });
    await writeFile(join(directory, file), contents, "utf8");
  }
  return directory;
}

describe("ontoly output bundle layout", () => {
  it("writes no copies of the graph's nodes, relationships or indexes", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-layout-"));
    const bundle = await createOntolyOutputBundle({ root, graph: createFixtureGraph(root), includeHtml: false });

    expect(bundle.files.filter((file) => file === "indexes.json" || file.startsWith("nodes/") || file.startsWith("relationships/"))).toEqual([]);
  });

  it("lists report records by id", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-reports-"));
    const directory = await writeFixtureBundle(root);

    const workspace = JSON.parse(await readFile(join(directory, "reports/workspace.json"), "utf8")) as { readonly nodeIds: readonly string[] };

    expect(workspace.nodeIds).toEqual(["mod:src/index.ts", "mod:src/isolated.ts", "workspace:bundle-fixture"]);
  });

  it("links SoftwareGraph.json to a shared graph file with the same bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-shared-"));
    const sharedGraphPath = join(root, "shared.json");
    await writeFile(sharedGraphPath, `${JSON.stringify(createFixtureGraph(root))}\n`, "utf8");

    const directory = await writeFixtureBundle(root, sharedGraphPath);

    expect((await stat(join(directory, "SoftwareGraph.json"))).ino).toBe((await stat(sharedGraphPath)).ino);
  });
});

describe("ontoly output bundle cleanup", () => {
  it("removes a file the previous manifest listed and this build does not write", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-prune-"));
    const directory = await writeEarlierBundle(root, {
      "manifest.json": JSON.stringify({ files: ["nodes/by-type/module.json"] }),
      "nodes/by-type/module.json": "[]",
    });

    await writeFixtureBundle(root);

    expect(await isPresent(join(directory, "nodes"))).toBe(false);
  });

  it("removes the all.json files that 1.x bundles left behind", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-legacy-"));
    const directory = await writeEarlierBundle(root, { "relationships/all.json": "[]" });

    await writeFixtureBundle(root);

    expect(await isPresent(join(directory, "relationships/all.json"))).toBe(false);
  });

  it("keeps files no manifest lists", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-foreign-"));
    const directory = await writeEarlierBundle(root, { "notes.md": "mine" });

    await writeFixtureBundle(root);

    expect(await isPresent(join(directory, "notes.md"))).toBe(true);
  });

  it("never deletes outside the bundle directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-output-escape-"));
    await writeFile(join(root, "keep.txt"), "mine", "utf8");
    await writeEarlierBundle(root, { "manifest.json": JSON.stringify({ files: ["../keep.txt"] }) });

    await writeFixtureBundle(root);

    expect(await isPresent(join(root, "keep.txt"))).toBe(true);
  });
});
