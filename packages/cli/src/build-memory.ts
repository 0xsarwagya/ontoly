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
const V8_CRASH_PATTERN = /\n<--- Last few GCs|FATAL ERROR: /;
const V8_OUT_OF_MEMORY_PATTERN = /FATAL ERROR: .*out of memory/;
/** Carries what the build thread prints as errors, so that descriptor 2 can be searched for a crash of V8. */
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

/** An `Error` loses its message on the way between processes, so its parts are sent. Any other thrown value is text. */
type SentError = string | { readonly message: string; readonly stack?: string | undefined; readonly code?: string | undefined };

export type BuildReport = BuildThreadResult | { readonly kind: "failed"; readonly error: SentError };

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
    stdio: ["ignore", "inherit", "pipe", "pipe", "ipc"],
  });
  const errorOutput = buildProcess.stdio[ERROR_OUTPUT_FD] as Readable;
  errorOutput.pipe(process.stderr, { end: false });
  buildProcess.send(request);
  return waitForReport(buildProcess);
}

function waitForReport(buildProcess: ChildProcess): Promise<BuildThreadResult> {
  let report: BuildReport | undefined;
  let output = "";
  let printedLength = 0;
  const printUpTo = (end: number): void => {
    process.stderr.write(output.slice(printedLength, end));
    printedLength = end;
  };
  buildProcess.once("message", (message: BuildReport) => {
    report = message;
  });
  buildProcess.stderr?.setEncoding("utf8").on("data", (text: string) => {
    output += text;
    printUpTo(findCrashStart(output));
  });

  return new Promise((resolve, reject) => {
    buildProcess.once("error", reject);
    buildProcess.once("close", (exitCode, signal) => {
      if (!report && V8_OUT_OF_MEMORY_PATTERN.test(output)) {
        resolve({ kind: "out-of-memory" });
        return;
      }

      printUpTo(output.length);
      if (!report) {
        reject(new Error(`The build process ended with ${signal ?? `exit code ${exitCode}`}.`));
      } else if (report.kind === "failed") {
        reject(receiveError(report.error));
      } else {
        resolve(report);
      }
    });
  });
}

function findCrashStart(output: string): number {
  const start = output.search(V8_CRASH_PATTERN);
  return start === -1 ? output.length : start;
}

export function describeError(error: unknown): SentError {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { message, stack, code }: NodeJS.ErrnoException = error;
  return { message, stack, code };
}

function receiveError(error: SentError): unknown {
  return typeof error === "string" ? error : Object.assign(new Error(error.message), error);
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
  // Bun has no such stream: its threads print to descriptor 2.
  const threadErrorOutput: Readable | null = thread.stderr;
  if (threadErrorOutput) {
    threadErrorOutput.pipe(errorOutput);
  } else {
    errorOutput.end();
  }

  return new Promise((resolve, reject) => {
    thread.once("error", (error: NodeJS.ErrnoException | undefined) => {
      if (error?.code === OUT_OF_MEMORY_ERROR_CODE) {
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
