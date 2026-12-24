import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSoftwareGraphWithArtifacts } from "@0xsarwagya/ontoly-compiler";
import { createTypeScriptFrontendPass } from "../src/index";

vi.mock("typescript", async (importOriginal) => {
  const { default: compiler } = await importOriginal<{ readonly default: typeof ts }>();
  return {
    default: {
      ...compiler,
      createEmitAndSemanticDiagnosticsBuilderProgram: vi.fn(compiler.createEmitAndSemanticDiagnosticsBuilderProgram),
    },
  };
});

describe("compiler program retention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["incremental", 0],
    ["watch", 1],
  ] as const)("creates a reusable program in %s mode %i times", async (mode, reusableProgramCount) => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-program-retention-"));
    await writeFile(join(root, "index.ts"), "export function start(): void {}\n", "utf8");

    await buildSoftwareGraphWithArtifacts({
      root,
      mode,
      cache: false,
      passes: [createTypeScriptFrontendPass()],
    });

    expect(ts.createEmitAndSemanticDiagnosticsBuilderProgram).toHaveBeenCalledTimes(reusableProgramCount);
  });
});
