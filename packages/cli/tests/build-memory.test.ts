import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { chooseHeapLimit } from "../src/build-memory";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const CLI_TIMEOUT_MS = 60_000;
/** Vitest cannot stop a test inside `spawnSync`, so a hanging command has its own, shorter limit. */
const SPAWN_TIMEOUT_MS = 50_000;
const SOURCE_MB = 40;
const IS_WINDOWS = process.platform === "win32";
const HAS_BUN = spawnSync("bun", ["--version"], { timeout: SPAWN_TIMEOUT_MS }).status === 0;

// A machine with little memory, seen by the CLI and by any process or thread it starts.
const SMALL_MACHINE = `
const os = require("node:os");
const v8 = require("node:v8");
const { syncBuiltinESMExports } = require("node:module");
const statistics = v8.getHeapStatistics();
v8.getHeapStatistics = () => ({ ...statistics, heap_size_limit: Number(process.env.TEST_HEAP_MB) * 1024 * 1024 });
os.totalmem = () => Number(process.env.TEST_MACHINE_MB) * 1024 * 1024;
process.constrainedMemory = () => 0;
process.stdin.isTTY = process.stdout.isTTY = process.env.TEST_TERMINAL === "1";
syncBuiltinESMExports();
`;

function createRepository(files: Readonly<Record<string, string>> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "ontoly-build-memory-"));
  mkdirSync(join(root, "src"));

  for (const [file, contents] of Object.entries({ "src/index.ts": "export function start(): void {}\n", ...files })) {
    writeFileSync(join(root, file), contents);
  }

  return root;
}

function createLargeSource(): string {
  return `/*${"x".repeat(SOURCE_MB * 1024 * 1024)}*/\n`;
}

interface CliRun {
  readonly cwd: string;
  readonly machineMb: number;
  readonly env?: NodeJS.ProcessEnv;
}

// Each array takes 240 MB, far more than the 16 MB a thread gets to stop in, so V8 ends the process.
const ABORTING_CONFIG = `const blocks: number[][] = [];
for (;;) blocks.push(new Array(30_000_000).fill(1.5));
export default {};
`;

const HEAP_MB = 40;
const TINY_MACHINE_MB = 40;
const ABORTING_MACHINE_MB = 400;
const SMALL_MACHINE_MB = 1_000;
const LARGE_MACHINE_MB = 16_000;

function listNodeArguments(cwd: string, cliArguments: readonly string[]): readonly string[] {
  const preload = join(mkdtempSync(join(tmpdir(), "ontoly-small-machine-")), "small-machine.cjs");
  writeFileSync(preload, SMALL_MACHINE);
  return ["--require", preload, CLI, "build", ...cliArguments, "--no-html"];
}

function createEnvironment(machineMb: number, env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, NODE_OPTIONS: "", TEST_HEAP_MB: String(HEAP_MB), TEST_MACHINE_MB: String(machineMb), ...env };
}

function runBuild({ cwd, machineMb, env }: CliRun, cliArguments: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, listNodeArguments(cwd, cliArguments), {
    cwd,
    encoding: "utf8",
    env: createEnvironment(machineMb, env),
    input: "\n\n",
    timeout: SPAWN_TIMEOUT_MS,
  });
}

describe("heap limit of a build", () => {
  it.each([
    ["three quarters of the machine's memory", { machineMemoryMb: 16_000, heapLimitMb: 4_000 }, 12_000],
    ["Node's own limit when that is larger", { machineMemoryMb: 4_000, heapLimitMb: 4_000 }, 4_000],
  ])("is %s", (_case, memory, heapMb) => {
    expect(chooseHeapLimit({ ...memory, nodeArguments: "" })).toBe(heapMb);
  });

  it.each(["--max-old-space-size=2000", "--max_old_space_size=2000", "--max-heap-size=2000", "--max-old-space-size-percentage=50"])(
    "is left to the user's %s",
    (nodeArguments) => {
      expect(chooseHeapLimit({ machineMemoryMb: 16_000, heapLimitMb: 2_000, nodeArguments })).toBeUndefined();
    },
  );
});

// Needs a build, which CI runs before the tests.
describe.skipIf(!existsSync(CLI))("a build on a small machine", () => {
  it.each([
    ["declaration files", "src/large.d.ts"],
    ["JavaScript the tsconfig leaves out", "src/large.js"],
  ])("is not refused for %s", (_case, largeFile) => {
    const cwd = createRepository({
      "tsconfig.json": JSON.stringify({ compilerOptions: { allowJs: false } }),
      [largeFile]: createLargeSource(),
    });

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB }, [".", "--no-cache"]).status).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("is not refused when the cache has the graph", () => {
    const cwd = createRepository({ "src/large.ts": createLargeSource() });
    runBuild({ cwd, machineMb: LARGE_MACHINE_MB }, ["."]);

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB }, ["."]).status).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("says that it ran out of memory", () => {
    expect(runBuild({ cwd: createRepository(), machineMb: TINY_MACHINE_MB }, ["."]).stderr).toContain("ONTOLY4003");
  }, CLI_TIMEOUT_MS);

  it("says so when V8 aborts the process", () => {
    const cwd = createRepository({ "ontoly.config.ts": ABORTING_CONFIG });
    const { status, stderr } = runBuild({ cwd, machineMb: ABORTING_MACHINE_MB }, ["."]);

    expect({ status, code: /ONTOLY\d+/.exec(stderr)?.[0] }).toEqual({ status: 1, code: "ONTOLY4003" });
  }, CLI_TIMEOUT_MS);

  it("never advises a heap", () => {
    expect(runBuild({ cwd: createRepository(), machineMb: TINY_MACHINE_MB }, ["."]).stderr).not.toMatch(/max-old-space-size|NODE_OPTIONS/);
  }, CLI_TIMEOUT_MS);

  it("reports a config it cannot load as often as one with a chosen heap", () => {
    const countWarnings = (env: NodeJS.ProcessEnv): number => {
      const cwd = createRepository({ "ontoly.config.ts": "export default {;\n" });
      return runBuild({ cwd, machineMb: SMALL_MACHINE_MB, env }, [".", "--no-cache"]).stderr.split("[ONTOLY_CONFIG_NOT_LOADED]").length;
    };

    expect(countWarnings({})).toBe(countWarnings({ NODE_OPTIONS: "--max-old-space-size=1000" }));
  }, CLI_TIMEOUT_MS);

  it.each([
    ["a rejected promise", "void Promise.reject(new Error('no .env.local'));", "no .env.local"],
    ["a timer", "setTimeout(() => { throw new TypeError('late failure'); });", "late failure"],
    ["a refused connection", "void Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));", "connect ECONNREFUSED"],
    ["an error with a cause", "void Promise.reject(new Error('outer', { cause: () => 1 }));", "outer"],
    ["an error with a code that JSON cannot hold", "void Promise.reject(Object.assign(new Error('odd code'), { code: 1n }));", "odd code"],
    ["a thrown string", "void Promise.reject('plain text');", "plain text"],
  ])("prints the message of %s that ends it", (_case, statement, message) => {
    const cwd = createRepository({ "package.json": '{"type":"module"}', "ontoly.config.ts": `${statement}\nexport default {};\n` });

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB }, ["."]).stderr).toContain(message);
  }, CLI_TIMEOUT_MS);

  it("prints what is written straight to descriptor 2", () => {
    const config = "import { writeSync } from 'node:fs';\nwriteSync(2, 'straight to 2');\nexport default {};\n";
    const cwd = createRepository({ "package.json": '{"type":"module"}', "ontoly.config.ts": config });

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB }, ["."]).stderr).toContain("straight to 2");
  }, CLI_TIMEOUT_MS);

  it.skipIf(!HAS_BUN)("works on Bun", () => {
    const { status } = spawnSync("bun", ["--bun", CLI, "build", ".", "--no-html"], { cwd: createRepository(), env: createEnvironment(SMALL_MACHINE_MB), timeout: SPAWN_TIMEOUT_MS });

    expect(status).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("succeeds when Node's watch mode uses the channel to the build process", () => {
    const env = { WATCH_REPORT_DEPENDENCIES: "1" };

    expect(runBuild({ cwd: createRepository(), machineMb: SMALL_MACHINE_MB, env }, ["."]).status).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("succeeds when a preloaded module sends and awaits messages in the build process", () => {
    const cwd = createRepository({
      "preload.cjs": "if (process.send) { process.send({ kind: 'out-of-memory' }); process.on('message', () => {}); }\n",
    });

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB, env: { NODE_OPTIONS: "--require ./preload.cjs" } }, ["."]).status).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("reports a build process that cannot start", () => {
    const cwd = createRepository({ "preload.cjs": "process.execPath = '/missing/node';\n" });
    const { stderr } = runBuild({ cwd, machineMb: SMALL_MACHINE_MB, env: { NODE_OPTIONS: "--require ./preload.cjs" } }, ["."]);

    expect(/ONTOLY\d+|Unhandled/.exec(stderr)?.[0]).toBe("ONTOLY0000");
  }, CLI_TIMEOUT_MS);

  it("asks for the folder once", () => {
    const cwd = createRepository({ "src/large.ts": createLargeSource() });
    const { stdout } = runBuild({ cwd, machineMb: LARGE_MACHINE_MB, env: { TEST_TERMINAL: "1" } }, []);

    expect(stdout.split("Folder to index").length - 1).toBe(1);
  }, CLI_TIMEOUT_MS);

  it("passes the exit code of a failed build on", () => {
    const cwd = createRepository({ occupied: "" });

    expect(runBuild({ cwd, machineMb: SMALL_MACHINE_MB }, [".", "--output", "occupied/output"]).status).toBe(1);
  }, CLI_TIMEOUT_MS);
});

describe.skipIf(!existsSync(CLI))("a remote build on a small machine", () => {
  const COMMITTER = {
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };

  function buildRemote(files: Readonly<Record<string, string>>, machineMb: number) {
    const remote = createRepository(files);
    const runGit = (...args: readonly string[]) => spawnSync("git", args, { cwd: remote, env: { ...process.env, ...COMMITTER }, timeout: SPAWN_TIMEOUT_MS });
    runGit("init", "--quiet");
    runGit("add", "--all");
    runGit("commit", "--quiet", "--no-gpg-sign", "--no-verify", "--message", "initial");
    const temporaryDirectory = mkdtempSync(join(tmpdir(), "ontoly-remote-build-"));
    const env = { TMPDIR: temporaryDirectory, TEMP: temporaryDirectory, TMP: temporaryDirectory };
    const { stdout, status } = runBuild({ cwd: createRepository(), machineMb, env }, ["--remote", pathToFileURL(remote).href]);
    const checkouts = readdirSync(temporaryDirectory).filter((name) => name.startsWith("ontoly-remote-"));
    return { status, cloneCount: stdout.split("Cloning remote repository").length - 1, checkoutCount: checkouts.length };
  }

  it("clones once and removes the checkout", () => {
    expect(buildRemote({ "src/large.ts": createLargeSource() }, LARGE_MACHINE_MB)).toEqual({ status: 0, cloneCount: 1, checkoutCount: 0 });
  }, CLI_TIMEOUT_MS);

  it("removes the checkout when the build fails", () => {
    expect(buildRemote({ "package.json": "{ not json" }, SMALL_MACHINE_MB).checkoutCount).toBe(0);
  }, CLI_TIMEOUT_MS);

  it("removes the checkout when it runs out of memory", () => {
    expect(buildRemote({}, TINY_MACHINE_MB)).toMatchObject({ status: 1, checkoutCount: 0 });
  }, CLI_TIMEOUT_MS);

  it("removes the checkout when V8 aborts the process", () => {
    expect(buildRemote({ "ontoly.config.ts": ABORTING_CONFIG }, ABORTING_MACHINE_MB)).toMatchObject({ status: 1, checkoutCount: 0 });
  }, CLI_TIMEOUT_MS);
});

describe.skipIf(IS_WINDOWS || !existsSync(CLI))("a signal to a build", () => {
  const GIT_EXIT_TIME_MS = 500;
  const listDescendants = (pid: number | undefined): readonly string[] =>
    String(spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8", timeout: SPAWN_TIMEOUT_MS }).stdout).split("\n").filter(Boolean);

  const isRunning = (pid: string): boolean => spawnSync("ps", ["-p", pid], { timeout: SPAWN_TIMEOUT_MS }).status === 0;

  async function startBuild(): Promise<ChildProcess> {
    const cwd = createRepository({ "src/large.ts": createLargeSource() });
    const build = spawn(process.execPath, listNodeArguments(cwd, [".", "--no-cache", "--progress"]), {
      cwd,
      env: createEnvironment(LARGE_MACHINE_MB),
      stdio: ["ignore", "pipe", "ignore"],
    });
    await new Promise((resolve, reject) => {
      build.stdout?.once("data", resolve);
      build.once("exit", () => reject(new Error("The build ended before it printed anything.")));
    });
    return build;
  }

  it.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGKILL", "SIGSEGV", "SIGABRT"] as const)(
    "%s ends it with that signal and leaves nothing running",
    async (signal) => {
      const build = await startBuild();
      const descendants = listDescendants(build.pid);
      const exitSignal = new Promise((resolve) => build.once("exit", (_code, received) => resolve(received)));
      build.kill(signal);

      const received = await exitSignal;
      await sleep(GIT_EXIT_TIME_MS);

      expect({ received, running: descendants.filter(isRunning) }).toEqual({ received: signal, running: [] });
    },
    CLI_TIMEOUT_MS,
  );
});
