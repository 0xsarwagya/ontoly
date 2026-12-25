import { fork } from "node:child_process";
import { once } from "node:events";
import { totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";
import { isMainThread, Worker, workerData } from "node:worker_threads";

const BYTES_PER_MB = 1024 * 1024;
/** The rest is for memory outside the heap and other programs. */
const MAX_MACHINE_MEMORY_SHARE = 0.75;
const HEAP_FLAG_PATTERN = /--max[-_](old[-_]space|heap)[-_]size/;
const OUT_OF_MEMORY_ERROR_CODE = "ERR_WORKER_OUT_OF_MEMORY";
const BUILD_THREAD_KIND = "ontoly-build";
/** How Node ends a process that V8 aborted, by platform. */
const ABORT_SIGNAL = "SIGABRT";
const ABORT_EXIT_CODE = 134;

export interface HeapInput {
  readonly machineMemoryMb: number;
  readonly heapLimitMb: number;
  /** The Node.js options of this process. */
  readonly nodeArguments: string;
}

type BuildThreadResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "out-of-memory" };

/** `aborted`: the process ended before it could report, which V8 causes when it runs out of memory. */
export type BuildProcessResult = BuildThreadResult | { readonly kind: "aborted" };

/** An `Error` loses its message on the way between processes, so its parts are sent. Any other thrown value is text. */
type SentError = string | { readonly message: string; readonly stack: string; readonly code?: string | number | undefined };

type BuildReport = BuildThreadResult | { readonly kind: "failed"; readonly error: SentError };

export interface BuildRequest<Task> {
  readonly cliUrl: string;
  readonly cliArguments: readonly string[];
  readonly heapLimitMb: number;
  readonly task: Task;
}

/** Node's watch mode and preloaded modules use the same channel, so each message is under a key only Ontoly uses. */
interface BuildMessage {
  readonly ontolyBuildRequest?: BuildRequest<unknown>;
  readonly ontolyBuildReport?: BuildReport;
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
export async function runBuildProcess<Task>(request: BuildRequest<Task>): Promise<BuildProcessResult> {
  const buildProcess = fork(fileURLToPath(new URL("./build-process.js", request.cliUrl)), {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  let report: BuildReport | undefined;
  buildProcess.on("message", (message: BuildMessage | null) => {
    report = message?.ontolyBuildReport ?? report;
  });
  const message: BuildMessage = { ontolyBuildRequest: request };
  // Without a callback, a process that did not start raises a second `error` event, which nothing listens for.
  buildProcess.send(message, () => {});

  // A report can arrive after the exit, but not after the channel closes.
  const [[exitCode, signal]] = await Promise.all([once(buildProcess, "exit"), once(buildProcess, "disconnect")]);

  if (report?.kind === "failed") {
    throw receiveError(report.error);
  }
  if (report) {
    return report;
  }
  if (signal === ABORT_SIGNAL || exitCode === ABORT_EXIT_CODE) {
    return { kind: "aborted" };
  }
  throw new Error(`The build process ended with ${signal ?? `exit code ${exitCode}`}.`);
}

/** Runs the build that the CLI asks this process for, and reports how it ended. */
export function serveBuildRequest(): void {
  const receiveMessage = (message: BuildMessage | null): void => {
    if (message?.ontolyBuildRequest) {
      process.off("message", receiveMessage);
      void reportBuild(message.ontolyBuildRequest);
    }
  };
  process.once("disconnect", endWithCli);
  process.on("message", receiveMessage);
}

async function reportBuild(request: BuildRequest<unknown>): Promise<void> {
  const report = await runBuildThread(request).catch((error: unknown): BuildReport => ({ kind: "failed", error: describeError(error) }));
  const message: BuildMessage = { ontolyBuildReport: report };
  process.send?.(message, () => {
    process.off("disconnect", endWithCli);
    process.disconnect();
  });
}

// Reaches a CLI that was killed too, and does not wait for the thread to reach a point where it can stop.
function endWithCli(): void {
  process.kill(process.pid, "SIGKILL");
}

function describeError(error: unknown): SentError {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const code: unknown = "code" in error ? error.code : undefined;
  return {
    message: String(error.message),
    stack: String(error.stack),
    code: typeof code === "string" || typeof code === "number" ? code : undefined,
  };
}

function receiveError(error: SentError): unknown {
  return typeof error === "string" ? error : Object.assign(new Error(error.message), error);
}

/** Runs the CLI in a thread with its own heap limit, which a running process cannot raise for itself. */
function runBuildThread<Task>(
  { cliUrl, cliArguments, heapLimitMb, task }: BuildRequest<Task>,
): Promise<BuildThreadResult> {
  const data: BuildThreadData<Task> = { kind: BUILD_THREAD_KIND, task };
  const thread = new Worker(new URL(cliUrl), {
    argv: [...cliArguments],
    resourceLimits: { maxOldGenerationSizeMb: heapLimitMb },
    workerData: data,
  });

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
