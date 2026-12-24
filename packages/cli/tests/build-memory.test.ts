import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseBuildMemory, formatHeapCommand, runWithHeap, type BuildProcessResult } from "../src/build-memory";

const BYTES_PER_MB = 1024 * 1024;

describe("build memory plan", () => {
  const plan = (sourceMb: number, machineMemoryMb: number, heapLimitMb = 4_000) =>
    chooseBuildMemory({ sourceBytes: sourceMb * BYTES_PER_MB, machineMemoryMb, heapLimitMb });

  it("keeps a small repository in the current process", () => {
    expect(plan(5, 16_000)).toEqual({ kind: "current-heap" });
  });

  it("gives a large repository a larger heap with a margin", () => {
    expect(plan(100, 32_000)).toEqual({ kind: "larger-heap", heapMb: 9_384 });
  });

  it("caps the heap at three quarters of the machine's memory", () => {
    expect(plan(100, 10_000)).toEqual({ kind: "larger-heap", heapMb: 7_500 });
  });

  it("refuses a repository the machine has no memory for", () => {
    expect(plan(100, 8_000)).toEqual({ kind: "insufficient-memory", requiredHeapMb: 6_256, machineMemoryMb: 8_000 });
  });

  it("never lowers the heap limit", () => {
    expect(plan(50, 5_000)).toEqual({ kind: "current-heap" });
  });
});

describe("heap command", () => {
  it("repeats the command with a heap size", () => {
    expect(formatHeapCommand(6_000, ["build", ".", "--no-prompt"]))
      .toBe("NODE_OPTIONS=--max-old-space-size=6000 ontoly build . --no-prompt");
  });

  it("quotes a path with a space", () => {
    expect(formatHeapCommand(6_000, ["build", "my repo"])).toBe("NODE_OPTIONS=--max-old-space-size=6000 ontoly build 'my repo'");
  });
});

describe("build with a larger heap", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["success", "process.exit(0)", { kind: "exited", exitCode: 0 }],
    ["a failure", "process.exit(3)", { kind: "exited", exitCode: 3 }],
    ["an out of memory abort", "process.abort()", { kind: "out-of-memory" }],
    ["the heap size and arguments", "process.exit(process.execArgv.includes('--max-old-space-size=512') && process.argv[2] === 'build' ? 7 : 1)", { kind: "exited", exitCode: 7 }],
  ])("reports %s", async (_case, script, expected) => {
    expect(await runScript(script)).toEqual(expected);
  });

  it.skipIf(process.platform === "win32")("reports an interrupt", async () => {
    const script = "process.kill(process.pid, 'SIGINT'); setInterval(() => {}, 1000)";

    expect(await runScript(script)).toEqual({ kind: "exited", exitCode: 130 });
  });

  async function runScript(script: string): Promise<BuildProcessResult> {
    const scriptPath = join(await mkdtemp(join(tmpdir(), "ontoly-heap-")), "cli.cjs");
    await writeFile(scriptPath, script, "utf8");
    vi.spyOn(process, "argv", "get").mockReturnValue([process.execPath, scriptPath]);

    return runWithHeap(512, ["build"]);
  }
});
