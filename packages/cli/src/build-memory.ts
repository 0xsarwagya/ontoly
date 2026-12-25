import { fork, type ChildProcess } from "node:child_process";
import { totalmem } from "node:os";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";
import { isMainThread, Worker, workerData } from "node:worker_threads";

const BYTES_PER_MB = 1024 * 1024;
/** The rest is for memory outside the heap and other programs. */
const MAX_MACHINE_MEMORY_SHARE = 0.75;
const HEAP_FLAG_PATTERN = /--max[-_](old[-_]space|heap)[-_]size/;
const OUT_OF_MEMORY_ERROR_CODE = "ERR_WORKER_OUT_OF_MEMORY";
const BUILD_THREAD_KIND = "ontoly-build";
const V8_OUT_OF_MEMORY_PATTERN = /FATAL ERROR: .*out of memory/;
/** Carries what the build prints as errors. Descriptor 2 of the build process holds only what Node prints in a crash. */
export const ERROR_OUTPUT_FD = 3;

export interface HeapInput {
  readonly machineMemoryMb: number;
  readonly heapLimitMb: number;
  /** The Node.js options of this process. */
  readonly nodeArguments: string;
}

export type BuildThreadResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "out-of-memory" };

export type BuildReport = BuildThreadResult | { readonly kind: "failed"; readonly error: unknown };

export interface BuildRequest<Task> {
  readonly cliUrl: string;
  readonly cliArguments: readonly string[];
  readonly heapLimitMb: number;
  readonly task: Task;
}

interface BuildThreadData<Task> {
  readonly kind: typeof BUILD_THREAD_KIND;
  readonly task: Task;
}

/** The heap a build may grow to on this machine. Undefined when the user chose a limit, which is never changed. */
export function findHeapLimit(): number | undefined {
  return chooseHeapLimit({
    machineMemoryMb: findMachineMemoryBytes() / BYTES_PER_MB,
    heapLimitMb: getHeapStatistics().heap_size_limit / BYTES_PER_MB,
    nodeArguments: [process.env.NODE_OPTIONS ?? "", ...process.execArgv].join(" "),
  });
}

export function chooseHeapLimit({ machineMemoryMb, heapLimitMb, nodeArguments }: HeapInput): number | undefined {
  return HEAP_FLAG_PATTERN.test(nodeArguments)
    ? undefined
    : Math.floor(Math.max(machineMemoryMb * MAX_MACHINE_MEMORY_SHARE, heapLimitMb));
}

/**
 * Runs the build thread in a process of its own. A thread at its heap limit gets 16 MB more to stop in; when one garbage
 * collection needs more than that, V8 aborts the whole process, and only another one can still report it.
 */
export function runBuildProcess<Task>(request: BuildRequest<Task>): Promise<BuildThreadResult> {
  const buildProcess = fork(fileURLToPath(new URL("./build-process.js", request.cliUrl)), {
    serialization: "advanced",
    stdio: ["ignore", "inherit", "pipe", "pipe", "ipc"],
  });
  const errorOutput = buildProcess.stdio[ERROR_OUTPUT_FD] as Readable;
  errorOutput.pipe(process.stderr, { end: false });
  buildProcess.send(request);
  return waitForReport(buildProcess);
}

function waitForReport(buildProcess: ChildProcess): Promise<BuildThreadResult> {
  let report: BuildReport | undefined;
  let crashOutput = "";
  buildProcess.once("message", (message: BuildReport) => {
    report = message;
  });
  buildProcess.stderr?.setEncoding("utf8").on("data", (text: string) => {
    crashOutput += text;
  });

  return new Promise((resolve, reject) => {
    buildProcess.once("error", reject);
    buildProcess.once("close", (exitCode, signal) => {
      if (report?.kind === "failed") {
        reject(report.error);
      } else if (report) {
        resolve(report);
      } else if (V8_OUT_OF_MEMORY_PATTERN.test(crashOutput)) {
        resolve({ kind: "out-of-memory" });
      } else {
        reject(new Error(`The build process ended with ${signal ?? `exit code ${exitCode}`}. ${crashOutput}`.trim()));
      }
    });
  });
}

/** Runs the CLI in a thread with its own heap limit, which a running process cannot raise for itself. */
export function runBuildThread<Task>(
  { cliUrl, cliArguments, heapLimitMb, task }: BuildRequest<Task>,
  errorOutput: Writable,
): Promise<BuildThreadResult> {
  const data: BuildThreadData<Task> = { kind: BUILD_THREAD_KIND, task };
  const thread = new Worker(new URL(cliUrl), {
    argv: [...cliArguments],
    resourceLimits: { maxOldGenerationSizeMb: heapLimitMb },
    stderr: true,
    workerData: data,
  });
  thread.stderr.pipe(errorOutput);

  return new Promise((resolve, reject) => {
    thread.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === OUT_OF_MEMORY_ERROR_CODE) {
        resolve({ kind: "out-of-memory" });
      } else {
        reject(error);
      }
    });
    thread.once("exit", (exitCode) => resolve({ kind: "exited", exitCode }));
  });
}

/** What `runBuildThread` was given, in the thread it started. */
export function readBuildThreadTask<Task>(): Task | undefined {
  const data: Partial<BuildThreadData<Task>> | null = isMainThread ? null : workerData;
  return data?.kind === BUILD_THREAD_KIND ? data.task : undefined;
}

// A container may allow less than the machine has. Without a limit Node reports 0 or a number above the total.
function findMachineMemoryBytes(): number {
  const constrainedBytes = process.constrainedMemory();
  return constrainedBytes > 0 ? Math.min(constrainedBytes, totalmem()) : totalmem();
}
