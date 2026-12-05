import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { compareCodeUnits, normalizePath } from "@0xsarwagya/ontoly-core";
import type { RepositoryDiscovery, SourceArtifact, SourceInventory, SourceProvider } from "../types";
import { runDeterministicTasks } from "../execution";

const execFileAsync = promisify(execFile);

const IGNORED_PARTS = new Set([
  ".artifacts",
  ".cache",
  ".eggs",
  ".expo",
  ".git",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".ontoly",
  ".pytest_cache",
  ".tox",
  ".turbo",
  ".venv",
  ".vite",
  "__pycache__",
  "artifacts",
  "build",
  "coverage",
  "dist",
  "downloads",
  "node_modules",
  "ontoly-output",
  "out",
  "outputs",
  "playwright-report",
  "temp",
  "test-results",
  "tmp",
  "venv",
  "work",
]);

export async function discoverRepository(
  rootInput = process.cwd(),
  provider?: SourceProvider,
  extraIgnored: readonly string[] = [],
): Promise<RepositoryDiscovery> {
  const root = resolve(rootInput);

  if (provider) {
    return discoverFromProvider(root, provider);
  }

  const packageJsonPath = await findUp("package.json", root);
  const packageJson = packageJsonPath ? await readPackageJson(packageJsonPath) : undefined;
  const files = await discoverFiles(root, extraIgnored);
  const packageName = typeof packageJson?.name === "string" ? packageJson.name : undefined;
  const packageManager = typeof packageJson?.packageManager === "string" ? packageJson.packageManager : undefined;
  const name = packageName ?? basename(root);

  return withOptionalProperties(
    {
      root,
      name,
      files,
    },
    {
      packageName,
      packageManager,
      packageJsonPath,
    },
  );
}

export async function createSourceInventory(
  root: string,
  provider?: SourceProvider,
  extraIgnored: readonly string[] = [],
  workers?: number,
): Promise<SourceInventory> {
  if (provider) {
    const sources = provider.listFiles().map((file): SourceArtifact => {
      return {
        path: file,
        kind: classifySource(file),
        digest: sha256Digest(provider.readFile(file) ?? ""),
      };
    });

    return {
      sources: sources.sort((left, right) => compareCodeUnits(left.path, right.path)),
    };
  }

  const files = await discoverFiles(root, extraIgnored);
  const sources = await runDeterministicTasks(
    files,
    async (file): Promise<SourceArtifact> => {
      const absolutePath = join(root, file);
      // Stat before reading: a write in between leaves an older mtime, so a freshness check rehashes the file.
      const { size, mtimeMs } = await stat(absolutePath);
      return {
        path: file,
        kind: classifySource(file),
        digest: sha256Digest(await readFile(absolutePath)),
        size,
        modifiedMs: mtimeMs,
      };
    },
    workers,
  );

  return {
    sources: [...sources].sort((left, right) => compareCodeUnits(left.path, right.path)),
  };
}

export function sha256Digest(contents: string | Buffer): string {
  return `sha256:${createHash("sha256").update(contents).digest("hex")}`;
}

function discoverFromProvider(root: string, provider: SourceProvider): RepositoryDiscovery {
  const files = [...provider.listFiles()].sort();
  const packageJson = readProviderPackageJson(provider);
  const packageName = typeof packageJson?.name === "string" ? packageJson.name : undefined;
  const packageManager = typeof packageJson?.packageManager === "string" ? packageJson.packageManager : undefined;
  const name = packageName ?? basename(root);

  return withOptionalProperties(
    {
      root,
      name,
      files,
    },
    {
      packageName,
      packageManager,
      packageJsonPath: provider.hasFile("package.json") ? normalizePath(join(root, "package.json")) : undefined,
    },
  );
}

function readProviderPackageJson(provider: SourceProvider): Record<string, unknown> | undefined {
  const contents = provider.readFile("package.json");

  if (contents === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(contents) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function findUp(fileName: string, start: string): Promise<string | undefined> {
  let current = resolve(start);

  while (true) {
    const candidate = join(current, fileName);

    if (await pathExists(candidate)) {
      return candidate;
    }

    const parent = dirname(current);

    if (parent === current) {
      return undefined;
    }

    current = parent;
  }
}

async function discoverFiles(root: string, extraIgnored: readonly string[] = []): Promise<readonly string[]> {
  const listed = await listGitWorkTreeCandidates(root, extraIgnored);
  if (listed) {
    return (await keepRegularFiles(root, listed)).sort();
  }

  const files: string[] = [];
  const isIgnored = createIgnoredPathMatcher(extraIgnored);
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries.sort((left, right) => compareCodeUnits(left.name, right.name))) {
      const absolute = join(directory, entry.name);
      const relativePath = normalizePath(relative(root, absolute));

      if (isIgnored(relativePath)) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }

      if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  };

  await walk(root);
  return files.sort();
}

/**
 * The paths Git counts as part of the work tree under `root`, less ignored ones: tracked, plus untracked and not
 * ignored. `.gitignore`, `.git/info/exclude` and the global excludes all apply, and Git does not descend into nested
 * repositories, such as submodules or worktrees checked out inside the tree. Not checked against the disk, so a
 * tracked file deleted from disk and a submodule are listed too. Undefined when `root` is not inside a Git work
 * tree, or Git is unavailable; callers then walk the directory instead.
 */
export async function listGitWorkTreeCandidates(
  root: string,
  extraIgnored: readonly string[] = [],
): Promise<string[] | undefined> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, maxBuffer: 512 * 1024 * 1024 },
    ));
  } catch {
    return undefined;
  }

  const isIgnored = createIgnoredPathMatcher(extraIgnored);
  return [...new Set(stdout.split("\0").filter((path) => path.length > 0))]
    .map(normalizePath)
    .filter((path) => !isIgnored(path));
}

/** Regular files only, as the directory walk keeps: Git also lists deleted tracked files and submodules. */
async function keepRegularFiles(root: string, paths: readonly string[]): Promise<string[]> {
  const regular = await Promise.all(
    paths.map(async (path) => ((await lstat(join(root, path)).catch(() => undefined))?.isFile() ? path : undefined)),
  );
  return regular.filter((path): path is string => path !== undefined);
}

function createIgnoredPathMatcher(extraIgnored: readonly string[]): (path: string) => boolean {
  const ignoredParts = buildIgnoredParts(extraIgnored);
  const ignoredPrefixes = extraIgnored.filter((part) => part.includes("/")).map(normalizePath);
  return (path) => shouldIgnorePath(path, ignoredParts, ignoredPrefixes);
}

function buildIgnoredParts(extraIgnored: readonly string[]): ReadonlySet<string> {
  const merged = new Set<string>(IGNORED_PARTS);
  for (const entry of extraIgnored) {
    if (!entry.includes("/")) {
      merged.add(entry);
    }
  }
  return merged;
}

function shouldIgnorePath(
  path: string,
  ignoredParts: ReadonlySet<string> = IGNORED_PARTS,
  ignoredPrefixes: readonly string[] = [],
): boolean {
  const normalized = normalizePath(path);

  if (normalized.split("/").some((part) => ignoredParts.has(part))) {
    return true;
  }

  for (const prefix of ignoredPrefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }

  return false;
}

function classifySource(path: string): SourceArtifact["kind"] {
  if (path === "package.json" || path.endsWith("/package.json")) {
    return "package";
  }

  if (path.endsWith(".json") || path.endsWith(".yaml") || path.endsWith(".yml") || path.endsWith(".toml")) {
    return "config";
  }

  if (path.endsWith(".graphql") || path.endsWith(".gql") || path.endsWith(".prisma") || path.endsWith(".sql")) {
    return "schema";
  }

  return "file";
}

async function readPackageJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

function withOptionalProperties<T extends object, O extends object>(target: T, optional: O): T & O {
  return {
    ...target,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  } as T & O;
}
