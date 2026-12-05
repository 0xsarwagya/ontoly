import { execFile } from "node:child_process";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { getGraphArtifactPaths, writeJsonFile, type GraphArtifactPaths } from "@0xsarwagya/ontoly-cache";
import { normalizePath, SOFTWARE_GRAPH_VERSION } from "@0xsarwagya/ontoly-core";
import { createSourceFingerprint } from "../cache";
import { discoverRepository, listGitWorkTreeCandidates, sha256Digest } from "../repository";
import type { SourceArtifact, SourceSnapshot } from "../types";

const execFileAsync = promisify(execFile);

/** Written next to the graph; kept out of the graph so that its hash depends on sources alone. */
export const SOURCE_SNAPSHOT_FILE = "sources.json";

/** Enough of the graph file to hold its leading `"version"` member. */
const GRAPH_HEAD_BYTES = 256;
const GRAPH_VERSION_PATTERN = /^\s*\{\s*"version"\s*:\s*"([^"]+)"/;

export interface GraphFreshness {
  readonly formatVersion: string | null;
  readonly isFormatCurrent: boolean;
  /** Null when the graph has no source snapshot to compare with. */
  readonly isStale: boolean | null;
  readonly changedFiles: number | null;
  readonly addedFiles: number | null;
  readonly removedFiles: number | null;
  readonly builtAtCommit: string | null;
}

export async function createSourceSnapshot(
  root: string,
  sources: readonly SourceArtifact[],
  exclude: readonly string[],
): Promise<SourceSnapshot> {
  return {
    fingerprint: createSourceFingerprint(sources),
    commit: await readHeadCommit(root),
    exclude: [...exclude],
    sources,
  };
}

/** Writes the snapshot beside the graph, or removes an older one when the graph's sources are unknown. */
export async function replaceSourceSnapshot(directory: string, snapshot: SourceSnapshot | undefined): Promise<void> {
  const path = join(directory, SOURCE_SNAPSHOT_FILE);
  await (snapshot ? writeJsonFile(path, snapshot) : rm(path, { force: true }));
}

/**
 * How the graph in `directory` compares with the work tree under `root`; undefined when there is no graph. Files
 * whose size and mtime match the snapshot are trusted; only the others are hashed.
 */
export async function checkGraphFreshness(rootInput: string, directory: string): Promise<GraphFreshness | undefined> {
  const root = resolve(rootInput);
  const paths = getGraphArtifactPaths({ root, directory });
  const graphHead = await readGraphHead(paths);
  if (graphHead === undefined) {
    return undefined;
  }

  const formatVersion = GRAPH_VERSION_PATTERN.exec(graphHead)?.[1] ?? null;
  const format = { formatVersion, isFormatCurrent: formatVersion === SOFTWARE_GRAPH_VERSION };
  const snapshot = await loadSourceSnapshot(paths.directory);
  if (!snapshot) {
    return { ...format, isStale: null, changedFiles: null, addedFiles: null, removedFiles: null, builtAtCommit: null };
  }

  const changes = await countSourceChanges(root, snapshot, paths.directory);
  return {
    ...format,
    isStale: changes.changedFiles + changes.addedFiles + changes.removedFiles > 0,
    ...changes,
    builtAtCommit: snapshot.commit,
  };
}

/** What is wrong with the graph in `directory`, with the fix; undefined when it is current. */
export function describeGraphFreshness(freshness: GraphFreshness, directory: string): string | undefined {
  if (!freshness.isFormatCurrent) {
    return `Graph in ${directory}/ has format ${freshness.formatVersion ?? "unknown"}, not this Ontoly's `
      + `${SOFTWARE_GRAPH_VERSION}, so answers may be wrong or incomplete. Run ontoly build . to rebuild it.`;
  }
  if (freshness.isStale === null) {
    return `Graph in ${directory}/ has no source snapshot, so Ontoly cannot tell whether it is current. `
      + "Run ontoly build . to record one.";
  }
  if (freshness.isStale) {
    return `Graph in ${directory}/ is stale: ${freshness.changedFiles} changed, ${freshness.addedFiles} added and `
      + `${freshness.removedFiles} removed files since it was built. Run ontoly build . to refresh it.`;
  }
  return undefined;
}

type SourceStatus = "unchanged" | "changed" | "missing";

async function countSourceChanges(
  root: string,
  snapshot: SourceSnapshot,
  graphDirectory: string,
): Promise<{ readonly changedFiles: number; readonly addedFiles: number; readonly removedFiles: number }> {
  // A graph written inside the tree under a name discovery does not ignore must not count as a source change.
  const graphPrefix = `${normalizePath(relative(root, graphDirectory))}/`;
  const isSource = (path: string): boolean => !path.startsWith(graphPrefix);
  // Git lists the tree in its own process while this one stats the recorded files.
  const listing = listWorkTreeCandidates(root, snapshot.exclude);
  const statuses = new Map(snapshot.sources
    .filter((source) => isSource(source.path))
    .map((source) => [source.path, readSourceStatus(root, source)] as const));
  const listed = new Set((await listing).filter(isSource));

  const recordedStatuses = [...statuses].map(([path, status]) => (listed.has(path) ? status : "missing"));
  return {
    changedFiles: recordedStatuses.filter((status) => status === "changed").length,
    addedFiles: [...listed].filter((path) => !statuses.has(path) && isRegularFile(join(root, path))).length,
    removedFiles: recordedStatuses.filter((status) => status === "missing").length,
  };
}

async function listWorkTreeCandidates(root: string, exclude: readonly string[]): Promise<readonly string[]> {
  return (await listGitWorkTreeCandidates(root, exclude)) ?? (await discoverRepository(root, undefined, exclude)).files;
}

/** Synchronous: thousands of async stats would queue ahead of the graph reads that run beside this check. */
function readSourceStatus(root: string, source: SourceArtifact): SourceStatus {
  const absolutePath = join(root, source.path);
  try {
    const stats = statSync(absolutePath, { throwIfNoEntry: false });
    if (!stats?.isFile()) {
      return "missing";
    }
    if (stats.size === source.size && stats.mtimeMs === source.modifiedMs) {
      return "unchanged";
    }
    return sha256Digest(readFileSync(absolutePath)) === source.digest ? "unchanged" : "changed";
  } catch {
    return "changed";
  }
}

function isRegularFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

async function loadSourceSnapshot(directory: string): Promise<SourceSnapshot | undefined> {
  try {
    const snapshot = JSON.parse(await readFile(join(directory, SOURCE_SNAPSHOT_FILE), "utf8")) as Partial<SourceSnapshot>;
    return Array.isArray(snapshot.sources) && Array.isArray(snapshot.exclude) ? snapshot as SourceSnapshot : undefined;
  } catch {
    return undefined;
  }
}

async function readGraphHead(paths: GraphArtifactPaths): Promise<string | undefined> {
  for (const path of [paths.graph, paths.legacyGraph]) {
    const handle = await open(path, "r").catch(() => undefined);
    if (!handle) {
      continue;
    }
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(GRAPH_HEAD_BYTES), 0, GRAPH_HEAD_BYTES, 0);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close();
    }
  }
  return undefined;
}

async function readHeadCommit(root: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: root });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
