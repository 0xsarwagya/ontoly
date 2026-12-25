import { Socket } from "node:net";
import { describeError, ERROR_OUTPUT_FD, runBuildThread, type BuildReport, type BuildRequest } from "./build-memory";

// Reaches a CLI that was killed too, and does not wait for the thread to reach a point where it can stop.
function endWithCli(): void {
  process.kill(process.pid, "SIGKILL");
}

async function reportBuild(request: BuildRequest<unknown>): Promise<void> {
  const errorOutput = new Socket({ fd: ERROR_OUTPUT_FD });
  const report = await runBuildThread(request, errorOutput).catch((error: unknown): BuildReport => ({ kind: "failed", error: describeError(error) }));
  process.send?.(report, () => process.off("disconnect", endWithCli));
}

process.once("disconnect", endWithCli);
process.once("message", (request: BuildRequest<unknown>) => void reportBuild(request));
