import { totalmem } from "node:os";
import { getHeapStatistics } from "node:v8";
import { isMainThread, Worker, workerData } from "node:worker_threads";

const BYTES_PER_MB = 1024 * 1024;
/** The rest is for memory outside the heap and other programs. */
const MAX_MACHINE_MEMORY_SHARE = 0.75;
const HEAP_FLAG_PATTERN = /--max[-_](old[-_]space|heap)[-_]size/;
const OUT_OF_MEMORY_ERROR_CODE = "ERR_WORKER_OUT_OF_MEMORY";
const BUILD_THREAD_KIND = "ontoly-build";

export interface HeapInput {
  readonly machineMemoryMb: number;
  readonly heapLimitMb: number;
  /** The Node.js options of this process. */
  readonly nodeArguments: string;
}

export type BuildThreadResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "out-of-memory" };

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

/** Runs the CLI at `cliUrl` in a thread with its own heap limit, which a running process cannot raise for itself. */
export function runBuildThread<Task>(cliUrl: string, heapLimitMb: number, task: Task): Promise<BuildThreadResult> {
  const data: BuildThreadData<Task> = { kind: BUILD_THREAD_KIND, task };
  const thread = new Worker(new URL(cliUrl), {
    argv: process.argv.slice(2),
    resourceLimits: { maxOldGenerationSizeMb: heapLimitMb },
    workerData: data,
  });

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
