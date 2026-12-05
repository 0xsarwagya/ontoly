import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SOFTWARE_GRAPH_VERSION } from "@0xsarwagya/ontoly-core";
import { checkGraphFreshness, createSourceInventory, createSourceSnapshot, SOURCE_SNAPSHOT_FILE } from "../src/index";

const GRAPH_DIRECTORY = "ontoly-output";

async function repositoryWithGraph(graphVersion = SOFTWARE_GRAPH_VERSION): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-freshness-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/a.ts"), "export function alpha() { return beta(); }\n");
  await writeFile(join(root, "src/b.ts"), "export function beta() { return 1; }\n");
  const { sources } = await createSourceInventory(root);
  await mkdir(join(root, GRAPH_DIRECTORY));
  await writeFile(join(root, GRAPH_DIRECTORY, "SoftwareGraph.json"), JSON.stringify({ version: graphVersion, nodes: [] }));
  await writeFile(join(root, GRAPH_DIRECTORY, SOURCE_SNAPSHOT_FILE), JSON.stringify(await createSourceSnapshot(root, sources, [])));
  return root;
}

describe("checkGraphFreshness", () => {
  it("reports a graph whose sources are unchanged as current", async () => {
    const root = await repositoryWithGraph();

    expect((await checkGraphFreshness(root, GRAPH_DIRECTORY))?.isStale).toBe(false);
  });

  it("hashes a file whose mtime moved and keeps the graph current when its contents did not change", async () => {
    const root = await repositoryWithGraph();
    await utimes(join(root, "src/a.ts"), new Date(), new Date(Date.now() + 60_000));

    expect((await checkGraphFreshness(root, GRAPH_DIRECTORY))?.isStale).toBe(false);
  });

  it("counts changed, added and removed files", async () => {
    const root = await repositoryWithGraph();
    await writeFile(join(root, "src/a.ts"), "export function alpha() { return 2; }\n");
    await writeFile(join(root, "src/c.ts"), "export function gamma() { return beta(); }\n");
    await rm(join(root, "src/b.ts"));

    expect(await checkGraphFreshness(root, GRAPH_DIRECTORY)).toMatchObject({
      isStale: true,
      changedFiles: 1,
      addedFiles: 1,
      removedFiles: 1,
    });
  });

  it("flags a graph in an older format that has no source snapshot", async () => {
    const root = await repositoryWithGraph("1.0.0");
    await rm(join(root, GRAPH_DIRECTORY, SOURCE_SNAPSHOT_FILE));

    expect(await checkGraphFreshness(root, GRAPH_DIRECTORY)).toMatchObject({
      formatVersion: "1.0.0",
      isFormatCurrent: false,
      isStale: null,
    });
  });
});
