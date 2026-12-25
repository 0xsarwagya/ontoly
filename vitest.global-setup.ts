import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const RUN_DIRECTORY_PREFIX = "ontoly-tests-";
const TEMPORARY_DIRECTORY_VARIABLES = ["TMPDIR", "TEMP", "TMP"];
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

function removeRunDirectory(runDirectory: string): void {
  try {
    // Windows refuses to delete a folder while a process that is still stopping uses it.
    rmSync(runDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    console.warn(`Could not remove the tests' temporary folder ${runDirectory}`, error);
  }
}

/** Test workers and the processes they start inherit this folder as their system temp directory. */
export default function useTemporaryDirectoryPerRun(): void {
  const isRestartInWatchMode = basename(tmpdir()).startsWith(RUN_DIRECTORY_PREFIX);
  if (isRestartInWatchMode) return;

  const runDirectory = mkdtempSync(join(tmpdir(), RUN_DIRECTORY_PREFIX));
  for (const variable of TEMPORARY_DIRECTORY_VARIABLES) process.env[variable] = runDirectory;

  // Unlike a Vitest teardown, this also runs when the run is interrupted.
  process.once("exit", () => removeRunDirectory(runDirectory));

  // pnpm and npm can send a signal twice. With `once`, the second would kill the process during the removal.
  for (const [signal, exitCode] of Object.entries(SIGNAL_EXIT_CODES)) process.on(signal, () => process.exit(exitCode));
}
