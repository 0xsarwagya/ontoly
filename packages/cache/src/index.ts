import { createReadStream } from "node:fs";
import { copyFile, link, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import type { SoftwareGraph } from "@0xsarwagya/ontoly-core";
import {
  compareCodeUnits,
  createSemanticIndex,
  decodeSemanticIndex,
  encodeSemanticIndex,
  rememberSemanticIndex,
  validateSemanticIndex,
  type SemanticIndex,
} from "@0xsarwagya/ontoly-core";

export interface GraphArtifactPaths {
  readonly root: string;
  readonly directory: string;
  readonly graph: string;
  readonly legacyGraph: string;
  readonly diagnostics: string;
  readonly metadata: string;
  readonly semanticIndex: string;
  readonly statistics: string;
  readonly cache: string;
  /** Directory holding one file per compiler product. */
  readonly products: string;
}

export interface PersistGraphOptions {
  readonly root: string;
  readonly directory?: string | undefined;
}

/** Where `ontoly build` writes its output bundle unless `--output` says otherwise. */
export const DEFAULT_BUILD_OUTPUT_DIRECTORY = "ontoly-output";

/**
 * The directory holding the repository's newest Software Graph: the build bundle (`ontoly-output`) or the
 * compiler's `.ontoly` (older builds, `ontoly analyze`). Readers default here, not to `.ontoly` alone, which
 * a default build never writes the graph to. Undefined when neither holds a graph.
 */
export async function findGraphArtifactDirectory(root: string): Promise<string | undefined> {
  let newest: { readonly directory: string; readonly modifiedMs: number } | undefined;
  for (const directory of [DEFAULT_BUILD_OUTPUT_DIRECTORY, ".ontoly"]) {
    const paths = getGraphArtifactPaths({ root, directory });
    const modifiedMs = (await modifiedTime(paths.graph)) ?? (await modifiedTime(paths.legacyGraph));
    if (modifiedMs !== undefined && (newest === undefined || modifiedMs > newest.modifiedMs)) {
      newest = { directory, modifiedMs };
    }
  }
  return newest?.directory;
}

async function modifiedTime(path: string): Promise<number | undefined> {
  return stat(path).then((stats) => stats.mtimeMs, () => undefined);
}

export function getGraphArtifactPaths(options: PersistGraphOptions): GraphArtifactPaths {
  const outputDirectory = options.directory ?? ".ontoly";
  const directory = isAbsolute(outputDirectory) ? outputDirectory : join(options.root, outputDirectory);

  return {
    root: options.root,
    directory,
    graph: join(directory, "SoftwareGraph.json"),
    legacyGraph: join(directory, "graph.json"),
    diagnostics: join(directory, "diagnostics.json"),
    metadata: join(directory, "metadata.json"),
    semanticIndex: join(directory, "index.json"),
    statistics: join(directory, "statistics.json"),
    cache: join(directory, "cache.json"),
    products: join(directory, "products"),
  };
}

export async function persistGraph(
  graph: SoftwareGraph,
  options: PersistGraphOptions,
): Promise<GraphArtifactPaths> {
  const paths = getGraphArtifactPaths(options);
  const semanticIndex = createSemanticIndex(graph);
  await mkdir(paths.directory, { recursive: true });

  await Promise.all([
    writeJsonAtomic(paths.graph, graph).then(() => writeGraphAlias(paths.graph, paths.legacyGraph)),
    writeJsonFile(paths.diagnostics, graph.diagnostics),
    writeJson(paths.metadata, graph.metadata),
    writeJsonFile(paths.semanticIndex, encodeSemanticIndex(semanticIndex)),
    writeJson(paths.statistics, createGraphStatistics(graph)),
  ]);

  return paths;
}

export async function loadGraph(options: PersistGraphOptions): Promise<SoftwareGraph> {
  const paths = getGraphArtifactPaths(options);
  return parseJson(await readFirstExisting([paths.graph, paths.legacyGraph])) as SoftwareGraph;
}

export async function loadSemanticIndex(options: PersistGraphOptions): Promise<SemanticIndex> {
  const paths = getGraphArtifactPaths(options);
  return decodeSemanticIndex(parseJson(await readFile(paths.semanticIndex)));
}

/**
 * The persisted semantic index, if it was built from the graph beside it, read without parsing that graph: the
 * graph's hash comes from metadata.json, written with it. Undefined when a file is missing or unreadable, the hashes
 * differ or the index is invalid, so the caller falls back to loading the graph.
 */
export async function loadCurrentSemanticIndex(options: PersistGraphOptions): Promise<SemanticIndex | undefined> {
  const paths = getGraphArtifactPaths(options);
  try {
    const [metadata, index] = await Promise.all([
      readFile(paths.metadata, "utf8").then((contents) => JSON.parse(contents) as Partial<SoftwareGraph["metadata"]>),
      loadSemanticIndex(options),
    ]);
    return index.graphHash === metadata.deterministicHash && validateSemanticIndex(index).length === 0 ? index : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The persisted semantic index when it matches the graph, else a rebuilt one, which is persisted. Pass the graph
 * when the caller already holds it: reading it again doubled the memory and time of every search.
 */
export async function loadOrCreateSemanticIndex(
  options: PersistGraphOptions,
  knownGraph?: SoftwareGraph,
): Promise<SemanticIndex> {
  const paths = getGraphArtifactPaths(options);
  const graphFor = (): Promise<SoftwareGraph> => (knownGraph ? Promise.resolve(knownGraph) : loadGraph(options));

  try {
    const [semanticIndex, graph] = await Promise.all([
      loadSemanticIndex(options),
      graphFor(),
    ]);
    if (validateSemanticIndex(semanticIndex, graph).length === 0) {
      rememberSemanticIndex(graph, semanticIndex);
      return semanticIndex;
    }
    const rebuilt = createSemanticIndex(graph);
    await mkdir(paths.directory, { recursive: true });
    await writeJsonFile(paths.semanticIndex, encodeSemanticIndex(rebuilt));
    return rebuilt;
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    const graph = await graphFor();
    const semanticIndex = createSemanticIndex(graph);
    await mkdir(paths.directory, { recursive: true });
    await writeJsonFile(paths.semanticIndex, encodeSemanticIndex(semanticIndex));
    return semanticIndex;
  }
}

export async function persistCompilerCache(
  options: PersistGraphOptions,
  cache: unknown,
): Promise<GraphArtifactPaths> {
  const paths = getGraphArtifactPaths(options);
  await mkdir(paths.directory, { recursive: true });
  await writeJson(paths.cache, cache);
  return paths;
}

/** Commits the graph and one file per product, then the manifest built from their sha256s, which commits them. */
export async function persistCompilerSnapshot(
  graph: SoftwareGraph,
  options: PersistGraphOptions,
  manifest: (productDigests: Readonly<Record<string, string>>) => unknown,
  products: Readonly<Record<string, unknown>> = {},
): Promise<GraphArtifactPaths> {
  const paths = getGraphArtifactPaths(options);
  await mkdir(paths.products, { recursive: true });
  const [, ...digests] = await Promise.all([
    writeJsonAtomic(paths.graph, graph),
    ...Object.entries(products).map(async ([productId, product]) => {
      const digest = createHash("sha256");
      await writeJsonAtomic(getCompilerProductPath(options, productId), product, digest);
      return [productId, digest.digest("hex")] as const;
    }),
  ]);
  await writeJsonAtomic(paths.cache, manifest(Object.fromEntries(digests)));
  await removeStaleProducts(paths, Object.keys(products).map(createProductFileName));
  return paths;
}

export function getCompilerProductPath(options: PersistGraphOptions, productId: string): string {
  return join(getGraphArtifactPaths(options).products, createProductFileName(productId));
}

function createProductFileName(productId: string): string {
  return `${encodeURIComponent(productId)}.json`;
}

async function removeStaleProducts(paths: GraphArtifactPaths, currentFiles: readonly string[]): Promise<void> {
  const current = new Set(currentFiles);
  const files = await readdir(paths.products);
  await Promise.all([
    // The single products file of compiler cache 3.0.0.
    rm(join(paths.directory, "products.json"), { force: true }),
    ...files.filter((file) => file.endsWith(".json") && !current.has(file)).map((file) => rm(join(paths.products, file), { force: true })),
  ]);
}

/** The listed products with the sha256 of each file as read; undefined when one is missing. */
export async function loadCompilerProductsWithDigests(
  options: PersistGraphOptions,
  productIds: readonly string[],
): Promise<{ readonly products: Record<string, unknown>; readonly digests: Record<string, string> } | undefined> {
  try {
    const loaded = await Promise.all(productIds.map(async (productId) => {
      const contents = await readFile(getCompilerProductPath(options, productId), "utf8");
      return { productId, product: JSON.parse(contents) as unknown, digest: createHash("sha256").update(contents).digest("hex") };
    }));
    return {
      products: Object.fromEntries(loaded.map(({ productId, product }) => [productId, product])),
      digests: Object.fromEntries(loaded.map(({ productId, digest }) => [productId, digest])),
    };
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function loadCompilerCache<T>(
  options: PersistGraphOptions,
  fallback: T,
): Promise<T> {
  const paths = getGraphArtifactPaths(options);

  try {
    const contents = await readFile(paths.cache, "utf8");
    return JSON.parse(contents) as T;
  } catch (error) {
    if (isMissingFileError(error)) {
      return fallback;
    }

    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, serializeJson(value), "utf8");
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Characters gathered before each write; large enough that writes are few, small next to any artifact. */
const WRITE_BUFFER_CHARS = 1 << 20;
/** Plain objects and arrays this shallow are written member by member; deeper values are small. */
const STREAM_DEPTH = 2;

/**
 * Writes `value` as compact JSON plus a newline, byte for byte what `JSON.stringify(value)` gives, but without
 * holding the whole document as one string. A graph larger than the longest string V8 allows (about 512 MB) then
 * still writes, where `JSON.stringify` threw "Invalid string length"; compact output is also 20-30% smaller.
 */
/** Streams `value` to `path` as compact JSON. A `digest`, if given, is fed exactly the bytes written. */
export async function writeJsonFile(path: string, value: unknown, digest?: Hash): Promise<void> {
  const handle = await open(path, "w");
  try {
    for (const buffer of bufferedJsonChunks(value)) {
      await handle.write(buffer);
      digest?.update(buffer);
    }
  } finally {
    await handle.close();
  }
}

function* bufferedJsonChunks(value: unknown): Generator<string> {
  let buffer = "";
  for (const chunk of jsonChunks(value, 0)) {
    buffer += chunk;
    if (buffer.length >= WRITE_BUFFER_CHARS) {
      yield buffer;
      buffer = "";
    }
  }
  yield `${buffer}\n`;
}

function digestJson(value: unknown): string {
  const digest = createHash("sha256");
  for (const buffer of bufferedJsonChunks(value)) {
    digest.update(buffer);
  }
  return digest.digest("hex");
}

function* jsonChunks(value: unknown, depth: number): Generator<string> {
  if (Array.isArray(value) && depth < STREAM_DEPTH) {
    yield "[";
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) yield ",";
      const item: unknown = value[index];
      // JSON.stringify writes null for these inside arrays.
      if (item === undefined || typeof item === "function" || typeof item === "symbol") yield "null";
      else yield* jsonChunks(item, depth + 1);
    }
    yield "]";
    return;
  }
  if (isPlainObject(value) && depth < STREAM_DEPTH) {
    yield "{";
    let first = true;
    for (const [key, member] of Object.entries(value)) {
      // ...and omits these from objects.
      if (member === undefined || typeof member === "function" || typeof member === "symbol") continue;
      yield `${first ? "" : ","}${JSON.stringify(key)}:`;
      first = false;
      yield* jsonChunks(member, depth + 1);
    }
    yield "}";
    return;
  }
  yield JSON.stringify(value) ?? "null";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  if (typeof (value as { readonly toJSON?: unknown }).toJSON === "function") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `graph.json` is the compatibility name for `SoftwareGraph.json`. A hard link keeps the two identical at no disk
 * cost; where links are unsupported it is a copy, as before. Removed first, so a graph renamed into place by an
 * atomic write never leaves the alias pointing at the old file.
 */
export async function writeGraphAlias(graphPath: string, aliasPath: string): Promise<void> {
  await rm(aliasPath, { force: true });
  await link(graphPath, aliasPath).catch(() => copyFile(graphPath, aliasPath));
}

/** Writes `value` atomically as compact JSON, or hard-links `sharedPath` when that file already holds those bytes. */
export async function writeSharedJsonFile(path: string, value: unknown, sharedPath?: string): Promise<void> {
  const isLinked = sharedPath !== undefined && (await linkIfSameJson(path, value, sharedPath));
  if (!isLinked) {
    await writeJsonAtomic(path, value);
  }
}

async function linkIfSameJson(path: string, value: unknown, sharedPath: string): Promise<boolean> {
  const sharedDigest = await digestFile(sharedPath).catch(() => undefined);
  if (sharedDigest === undefined || sharedDigest !== digestJson(value)) return false;
  const linkPath = createTemporaryPath(path);
  try {
    await link(sharedPath, linkPath);
    await rename(linkPath, path);
    // Dated like a fresh write, so readers choosing the newest graph still pick this one.
    const now = new Date();
    await utimes(path, now, now);
    return true;
  } catch {
    // Where links are unsupported, the caller writes a copy.
    return false;
  } finally {
    await rm(linkPath, { force: true });
  }
}

async function digestFile(path: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: WRITE_BUFFER_CHARS })) {
    digest.update(chunk as Buffer);
  }
  return digest.digest("hex");
}

function createTemporaryPath(path: string): string {
  return `${path}.${process.pid}.${randomUUID()}.tmp`;
}

async function writeJsonAtomic(path: string, value: unknown, digest?: Hash): Promise<void> {
  const temporaryPath = createTemporaryPath(path);
  try {
    await writeJsonFile(temporaryPath, value, digest);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

// Decoded in one step: readFile(path, "utf8") joins a decoded string per chunk, and JSON.parse takes about twice as
// long on the result when the file is hundreds of megabytes.
function parseJson(contents: Buffer): unknown {
  return JSON.parse(contents.toString("utf8"));
}

async function readFirstExisting(paths: readonly string[]): Promise<Buffer> {
  let lastError: unknown;

  for (const path of paths) {
    try {
      return await readFile(path);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

function createGraphStatistics(graph: SoftwareGraph): Record<string, unknown> {
  return {
    files: graph.metadata.fileCount,
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    diagnostics: graph.diagnostics.length,
    nodesByType: countBy(graph.nodes.map((node) => node.type)),
    edgesByType: countBy(graph.edges.map((edge) => edge.type)),
    parserVersions: graph.metadata.parserVersions,
    deterministicHash: graph.metadata.deterministicHash,
  };
}

function countBy(values: readonly string[]): Record<string, number> {
  return Object.fromEntries(
    [...values.reduce((counts, value) => {
      counts.set(value, (counts.get(value) ?? 0) + 1);
      return counts;
    }, new Map<string, number>()).entries()].sort(([left], [right]) => compareCodeUnits(left, right)),
  );
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}
