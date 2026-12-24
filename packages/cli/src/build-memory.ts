import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { constants, totalmem } from "node:os";
import { getHeapStatistics } from "node:v8";
import { discoverRepository, loadOntolyConfig } from "@0xsarwagya/ontoly-compiler";

const BYTES_PER_MB = 1024 * 1024;
const ANALYZED_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go",
]);

// Measured: 49 MB of source, 13,652 files, builds with a heap of 3,200 MB.
const BASE_HEAP_MB = 256;
const HEAP_MB_PER_SOURCE_MB = 60;
/** The estimate can be off by this much before a build runs out of memory. */
const HEAP_MARGIN = 1.5;
/** The rest is for memory outside the heap and other programs. */
const MAX_MACHINE_MEMORY_SHARE = 0.75;

const HEAP_FLAG_PATTERN = /--max[-_]old[-_]space[-_]size/;
const SIGNAL_EXIT_CODE_BASE = 128;
// An abort exits with 134 on every platform, though Windows numbers SIGABRT differently.
const OUT_OF_MEMORY_EXIT_CODE = 134;

export interface BuildMemoryInput {
  readonly sourceBytes: number;
  readonly heapLimitMb: number;
  readonly machineMemoryMb: number;
}

export type BuildMemoryPlan =
  | { readonly kind: "current-heap" }
  | { readonly kind: "larger-heap"; readonly heapMb: number }
  | { readonly kind: "insufficient-memory"; readonly requiredHeapMb: number; readonly machineMemoryMb: number };

export type BuildProcessResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "out-of-memory" };

/** How to run a build of `root` in this process' environment. A heap size the user chose is never changed. */
export async function planBuildMemory(root: string): Promise<BuildMemoryPlan> {
  if (hasChosenHeapSize()) {
    return { kind: "current-heap" };
  }

  return chooseBuildMemory({
    sourceBytes: await measureSourceBytes(root),
    heapLimitMb: getHeapStatistics().heap_size_limit / BYTES_PER_MB,
    machineMemoryMb: findMachineMemoryBytes() / BYTES_PER_MB,
  });
}

export function chooseBuildMemory({ sourceBytes, heapLimitMb, machineMemoryMb }: BuildMemoryInput): BuildMemoryPlan {
  const requiredHeapMb = Math.ceil(BASE_HEAP_MB + (sourceBytes / BYTES_PER_MB) * HEAP_MB_PER_SOURCE_MB);
  const comfortableHeapMb = Math.ceil(requiredHeapMb * HEAP_MARGIN);
  const maxHeapMb = Math.floor(machineMemoryMb * MAX_MACHINE_MEMORY_SHARE);

  if (comfortableHeapMb <= heapLimitMb) {
    return { kind: "current-heap" };
  }

  if (requiredHeapMb > maxHeapMb) {
    return { kind: "insufficient-memory", requiredHeapMb, machineMemoryMb: Math.floor(machineMemoryMb) };
  }

  const heapMb = Math.min(comfortableHeapMb, maxHeapMb);
  return heapMb > heapLimitMb ? { kind: "larger-heap", heapMb } : { kind: "current-heap" };
}

/** Runs this CLI again with a larger heap, which Node only takes at startup. */
export function runWithHeap(heapMb: number, cliArguments: readonly string[]): Promise<BuildProcessResult> {
  const child = spawn(
    process.execPath,
    [...process.execArgv, `--max-old-space-size=${heapMb}`, process.argv[1] ?? "", ...cliArguments],
    { stdio: "inherit" },
  );
  const stopChild = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  process.on("SIGINT", stopChild).on("SIGTERM", stopChild);

  return new Promise<BuildProcessResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      const exitCode = signal ? SIGNAL_EXIT_CODE_BASE + constants.signals[signal] : code ?? 1;
      resolve(exitCode === OUT_OF_MEMORY_EXIT_CODE ? { kind: "out-of-memory" } : { kind: "exited", exitCode });
    });
  }).finally(() => {
    process.off("SIGINT", stopChild).off("SIGTERM", stopChild);
  });
}

/** The command line that repeats this one with a heap of `heapMb`. */
export function formatHeapCommand(heapMb: number, cliArguments: readonly string[]): string {
  return [`NODE_OPTIONS=--max-old-space-size=${heapMb}`, "ontoly", ...cliArguments.map(quoteArgument)].join(" ");
}

function quoteArgument(argument: string): string {
  return /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`;
}

function hasChosenHeapSize(): boolean {
  return HEAP_FLAG_PATTERN.test([process.env.NODE_OPTIONS ?? "", ...process.execArgv].join(" "));
}

// A container may allow less than the machine has. Without a limit Node reports 0 or a number above the total.
function findMachineMemoryBytes(): number {
  const constrainedBytes = process.constrainedMemory();
  return constrainedBytes > 0 ? Math.min(constrainedBytes, totalmem()) : totalmem();
}

async function measureSourceBytes(root: string): Promise<number> {
  const config = await loadOntolyConfig(root);
  const { files } = await discoverRepository(root, undefined, config.exclude);
  const sizes = await Promise.all(
    files
      .filter((file) => ANALYZED_EXTENSIONS.has(extname(file).toLowerCase()))
      .map((file) => stat(join(root, file)).then((stats) => stats.size, () => 0)),
  );
  return sizes.reduce((total, size) => total + size, 0);
}
