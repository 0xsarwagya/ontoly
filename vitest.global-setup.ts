import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEMPORARY_DIRECTORY_VARIABLES = ["TMPDIR", "TEMP", "TMP"];
const HANGUP_EXIT_CODE = 129;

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
  const runDirectory = mkdtempSync(join(tmpdir(), "ontoly-tests-"));
  for (const variable of TEMPORARY_DIRECTORY_VARIABLES) process.env[variable] = runDirectory;

  // Unlike a Vitest teardown, this also runs when the run is interrupted, and only after the workers stop.
  process.once("exit", () => removeRunDirectory(runDirectory));
  process.once("SIGHUP", () => process.exit(HANGUP_EXIT_CODE));
}
