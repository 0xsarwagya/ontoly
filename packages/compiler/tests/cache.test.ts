import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeId } from "@0xsarwagya/ontoly-core";
import { describe, expect, it } from "vitest";
import {
  buildSoftwareGraphWithArtifacts,
  type CompilerPass,
  type CompilerProgressEvent,
} from "../src/index";

describe("incremental compiler cache", () => {
  it("skips semantic stages when every compiler input is unchanged", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    const progress: CompilerProgressEvent[] = [];
    let executions = 0;
    const pass = fixturePass("1.0.0", () => {
      executions += 1;
    });
    const options = {
      root,
      cacheDir,
      cache: true,
      mode: "incremental" as const,
      write: false,
      passes: [pass],
    };

    const cold = await buildSoftwareGraphWithArtifacts(options);
    const committed = (await stat(join(cacheDir, "cache.json"))).mtimeMs;
    const warm = await buildSoftwareGraphWithArtifacts({
      ...options,
      onProgress: (event) => {
        progress.push(event);
      },
    });

    expect(cold.status).toBe("success");
    expect(cold.cache).toMatchObject({ hit: false, reason: "missing" });
    expect(warm.cache).toMatchObject({ hit: true, reason: "hit" });
    // A hit reuses the snapshot it verified instead of writing the same files again.
    expect((await stat(join(cacheDir, "cache.json"))).mtimeMs).toBe(committed);
    expect((await buildSoftwareGraphWithArtifacts(options)).cache).toMatchObject({ hit: true, reason: "hit" });
    expect(warm.graph?.metadata.deterministicHash).toBe(cold.graph?.metadata.deterministicHash);
    expect(warm.products.get("fixture-product")).toEqual({ version: "1.0.0" });
    expect(executions).toBe(1);
    expect(warm.profile.stages.filter((stage) => stage.status === "skipped").map((stage) => stage.stage)).toContain(
      "core-compiler-passes",
    );
    expect(progress.some((event) => event.stage === "graph-construction" && event.phase === "skipped")).toBe(true);
  });

  it("reports exact source invalidation and rebuilds changed inputs", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    let executions = 0;
    const pass = fixturePass("1.0.0", () => {
      executions += 1;
    });
    const options = {
      root,
      cacheDir,
      cache: true,
      mode: "incremental" as const,
      write: false,
      passes: [pass],
    };

    await buildSoftwareGraphWithArtifacts(options);
    await writeFile(join(root, "src", "index.ts"), "export const answer = 43;\n", "utf8");
    const changed = await buildSoftwareGraphWithArtifacts(options);

    expect(changed.cache).toMatchObject({
      hit: false,
      reason: "sources-changed",
      invalidation: {
        added: [],
        modified: ["src/index.ts"],
        removed: [],
      },
    });
    expect(executions).toBe(2);
  });

  it("invalidates snapshots when a compiler pass version changes", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    const options = {
      root,
      cacheDir,
      cache: true,
      mode: "incremental" as const,
      write: false,
    };

    await buildSoftwareGraphWithArtifacts({ ...options, passes: [fixturePass("1.0.0")] });
    const changed = await buildSoftwareGraphWithArtifacts({ ...options, passes: [fixturePass("2.0.0")] });

    expect(changed.cache).toMatchObject({ hit: false, reason: "incompatible" });
  });

  it("rebuilds instead of silently dropping missing frontend products", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    let executions = 0;
    const pass = fixturePass("1.0.0", () => {
      executions += 1;
    });
    const options = {
      root,
      cacheDir,
      cache: true,
      mode: "incremental" as const,
      write: false,
      passes: [pass],
    };

    await buildSoftwareGraphWithArtifacts(options);
    await rm(join(cacheDir, "products", "fixture-product.json"));
    const rebuilt = await buildSoftwareGraphWithArtifacts(options);

    expect(rebuilt.cache).toMatchObject({ hit: false, reason: "products-missing" });
    expect(executions).toBe(2);
  });

  it("checks products against the sha256 of the file the manifest committed", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    let executions = 0;
    const pass = fixturePass("1.0.0", () => {
      executions += 1;
    });
    const options = {
      root,
      cacheDir,
      cache: true,
      mode: "incremental" as const,
      write: false,
      passes: [pass],
    };

    await buildSoftwareGraphWithArtifacts(options);
    const productsPath = join(cacheDir, "products", "fixture-product.json");
    const products = await readFile(productsPath, "utf8");
    const manifest = JSON.parse(await readFile(join(cacheDir, "cache.json"), "utf8")) as {
      readonly productDigests: Readonly<Record<string, string>>;
    };
    expect(manifest.productDigests["fixture-product"]).toBe(createHash("sha256").update(products).digest("hex"));

    // Same products, different bytes: the file is no longer the one that was committed.
    await writeFile(productsPath, JSON.stringify(JSON.parse(products), null, 2), "utf8");
    const rebuilt = await buildSoftwareGraphWithArtifacts(options);

    expect(rebuilt.cache).toMatchObject({ hit: false, reason: "products-mismatch" });
    expect(executions).toBe(2);
    expect((await buildSoftwareGraphWithArtifacts(options)).cache).toMatchObject({ hit: true, reason: "hit" });
  });

  it("reports a compiler cache 3.0.0 manifest as incompatible", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    const options = { root, cacheDir, cache: true, mode: "incremental" as const, write: false, passes: [fixturePass("1.0.0")] };
    await buildSoftwareGraphWithArtifacts(options);
    const manifestPath = join(cacheDir, "cache.json");
    const { productDigests: _productDigests, ...manifest } = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: "3.0.0", productsFingerprint: "0" }), "utf8");

    const rebuilt = await buildSoftwareGraphWithArtifacts(options);

    expect(rebuilt.cache.reason).toBe("incompatible");
  });

  it("removes the single products.json of compiler cache 3.0.0", async () => {
    const root = await createFixture();
    const cacheDir = join(root, ".ontoly", "cache", "compiler");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "products.json"), "{}", "utf8");

    await buildSoftwareGraphWithArtifacts({ root, cacheDir, cache: true, mode: "incremental", write: false, passes: [fixturePass("1.0.0")] });

    await expect(stat(join(cacheDir, "products.json"))).rejects.toThrow();
  });
});

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-cache-test-"));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "cache-fixture" }), "utf8");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "export const answer = 42;\n", "utf8");
  return root;
}

function fixturePass(version: string, onRun: () => void = () => {}): CompilerPass {
  return {
    id: "test:cache-fixture",
    version,
    kind: "semantic",
    stage: "core-compiler-passes",
    semantic: true,
    run: () => {
      onRun();
      return {
        products: { "fixture-product": { version } },
        nodes: [{
          id: createNodeId({ type: "Module", name: "src/index.ts" }),
          type: "Module",
          name: "src/index.ts",
          file: "src/index.ts",
        }],
      };
    },
  };
}
