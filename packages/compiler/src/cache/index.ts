import {
  loadCompilerCache,
  loadCompilerProductsWithDigests,
  loadGraph,
  type PersistGraphOptions,
} from "@0xsarwagya/ontoly-cache";
import { compareCodeUnits, stableHash, stableStringify, type SoftwareGraph } from "@0xsarwagya/ontoly-core";
import {
  COMPILER_PIPELINE_VERSION,
  COMPILER_STAGE_IDS,
  type CompilerCacheView,
  type CompilerContext,
  type CompilerInvalidation,
  type CompilerPipelineState,
  type SourceArtifact,
} from "../types";

// 2.0.0: productsFingerprint became the sha256 of products.json, not a stableHash of the parsed products.
// 3.0.0: 64-bit stable ids and hashes, code-unit ordering, and real sha256 source digests.
// 4.0.0: one file per product under products/, each with its sha256 in productDigests.
export const COMPILER_CACHE_VERSION = "4.0.0";

export interface CompilerCacheManifest {
  readonly version: typeof COMPILER_CACHE_VERSION;
  readonly pipelineVersion: string;
  readonly graphHash: string;
  readonly sourceFingerprint: string;
  readonly configurationFingerprint: string;
  readonly passFingerprint: string;
  /** sha256 of each product file as written, by product id. */
  readonly productDigests: Readonly<Record<string, string>>;
  readonly sources: readonly SourceArtifact[];
}

export interface LoadedCompilerCache {
  readonly view: CompilerCacheView;
  readonly graph?: SoftwareGraph | undefined;
  readonly products?: ReadonlyMap<string, unknown> | undefined;
}

export async function loadCompilerBuildCache(
  context: CompilerContext,
  state: CompilerPipelineState,
): Promise<LoadedCompilerCache> {
  const sourceFingerprint = createSourceFingerprint(state.sources?.sources ?? []);
  const emptyInvalidation = createInvalidation([], []);

  if (!context.invocation.cacheEnabled || context.invocation.mode === "clean") {
    return {
      view: createCacheView({
        compatible: false,
        hit: false,
        reason: "disabled",
        sourceFingerprint,
        invalidation: emptyInvalidation,
      }),
    };
  }

  const options = cacheOptions(context);

  try {
    const manifest = await loadCompilerCache<CompilerCacheManifest | null>(options, null);

    if (!manifest || !isCompilerCacheManifest(manifest)) {
      return {
        view: createCacheView({
          compatible: false,
          hit: false,
          reason: "missing",
          sourceFingerprint,
          invalidation: emptyInvalidation,
        }),
      };
    }

    const invalidation = createInvalidation(manifest.sources, state.sources?.sources ?? []);
    const compatible = manifest.version === COMPILER_CACHE_VERSION
      && manifest.pipelineVersion === COMPILER_PIPELINE_VERSION
      && manifest.configurationFingerprint === createConfigurationFingerprint(context)
      && manifest.passFingerprint === createPassFingerprint(context);

    if (!compatible) {
      return {
        view: createCacheView({
          compatible: false,
          hit: false,
          reason: "incompatible",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    if (manifest.sourceFingerprint !== sourceFingerprint || hasInvalidation(invalidation)) {
      return {
        view: createCacheView({
          compatible: true,
          hit: false,
          reason: "sources-changed",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    let graph: SoftwareGraph;
    let loaded: Awaited<ReturnType<typeof loadCompilerProductsWithDigests>>;
    try {
      [graph, loaded] = await Promise.all([
        loadGraph(options),
        loadCompilerProductsWithDigests(options, Object.keys(manifest.productDigests)),
      ]);
    } catch (error) {
      return {
        view: createCacheView({
          compatible: true,
          hit: false,
          reason: isMissingFileError(error) ? "graph-missing" : "read-failed",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    if (loaded === undefined) {
      return {
        view: createCacheView({
          compatible: true,
          hit: false,
          reason: "products-missing",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    if (graph.metadata.deterministicHash !== manifest.graphHash) {
      return {
        view: createCacheView({
          compatible: true,
          hit: false,
          reason: "graph-mismatch",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    if (!hasSameDigests(loaded.digests, manifest.productDigests)) {
      return {
        view: createCacheView({
          compatible: true,
          hit: false,
          reason: "products-mismatch",
          sourceFingerprint,
          previousGraphHash: manifest.graphHash,
          invalidation,
          manifest,
        }),
      };
    }

    return {
      graph,
      products: new Map(Object.entries(loaded.products).sort(([left], [right]) => compareCodeUnits(left, right))),
      view: createCacheView({
        compatible: true,
        hit: true,
        reason: "hit",
        sourceFingerprint,
        previousGraphHash: manifest.graphHash,
        invalidation,
        manifest,
      }),
    };
  } catch {
    return {
      view: createCacheView({
        compatible: false,
        hit: false,
        reason: "read-failed",
        sourceFingerprint,
        invalidation: emptyInvalidation,
      }),
    };
  }
}

export function createCompilerCacheManifest(
  context: CompilerContext,
  state: CompilerPipelineState,
  graph: SoftwareGraph,
  productDigests: Readonly<Record<string, string>>,
): CompilerCacheManifest {
  return {
    version: COMPILER_CACHE_VERSION,
    pipelineVersion: COMPILER_PIPELINE_VERSION,
    graphHash: graph.metadata.deterministicHash,
    sourceFingerprint: createSourceFingerprint(state.sources?.sources ?? []),
    configurationFingerprint: createConfigurationFingerprint(context),
    passFingerprint: createPassFingerprint(context),
    productDigests,
    sources: [...(state.sources?.sources ?? [])]
      .map((source) => ({ ...source }))
      .sort((left, right) => compareCodeUnits(left.path, right.path)),
  };
}

export function compilerCacheOptions(context: CompilerContext): PersistGraphOptions {
  return cacheOptions(context);
}

export function createSourceFingerprint(sources: readonly SourceArtifact[]): string {
  return stableHash(stableStringify(
    [...sources]
      .map(({ path, kind, digest }) => ({ path, kind, digest }))
      .sort((left, right) => compareCodeUnits(left.path, right.path)),
  ));
}

function createConfigurationFingerprint(context: CompilerContext): string {
  return stableHash(stableStringify({
    include: [...context.config.include],
    exclude: [...context.config.exclude],
    parsers: context.config.parsers,
    plugins: [...context.config.plugins],
  }));
}

function createPassFingerprint(context: CompilerContext): string {
  const passes = COMPILER_STAGE_IDS.flatMap((stage) =>
    context.passManager.passesForStage(stage).map((pass) => ({
      id: pass.id,
      cacheKey: pass.cacheKey ?? pass.version ?? "unversioned",
      stage,
    })),
  );
  const validationHooks = context.validationHooks.map((hook) => ({
    id: hook.id,
    version: hook.version ?? "unversioned",
  }));
  return stableHash(stableStringify({ passes, validationHooks }));
}

function createInvalidation(
  previous: readonly SourceArtifact[],
  current: readonly SourceArtifact[],
): CompilerInvalidation {
  const previousByPath = new Map(previous.map((source) => [source.path, source] as const));
  const currentByPath = new Map(current.map((source) => [source.path, source] as const));
  const added = [...currentByPath.keys()].filter((path) => !previousByPath.has(path)).sort();
  const removed = [...previousByPath.keys()].filter((path) => !currentByPath.has(path)).sort();
  const modified = [...currentByPath.entries()]
    .filter(([path, source]) => previousByPath.has(path) && previousByPath.get(path)?.digest !== source.digest)
    .map(([path]) => path)
    .sort();
  return { added, modified, removed };
}

function createCacheView(input: Omit<CompilerCacheView, "entries"> & {
  readonly manifest?: CompilerCacheManifest | undefined;
}): CompilerCacheView {
  const { manifest, ...view } = input;
  return {
    ...view,
    entries: manifest ? new Map([["manifest", manifest]]) : new Map(),
  };
}

function hasSameDigests(read: Readonly<Record<string, string>>, committed: Readonly<Record<string, string>>): boolean {
  return Object.entries(committed).every(([productId, digest]) => read[productId] === digest);
}

function hasInvalidation(invalidation: CompilerInvalidation): boolean {
  return invalidation.added.length > 0
    || invalidation.modified.length > 0
    || invalidation.removed.length > 0;
}

function cacheOptions(context: CompilerContext): PersistGraphOptions {
  return {
    root: context.invocation.root,
    directory: context.invocation.cacheDir,
  };
}

function isCompilerCacheManifest(value: unknown): value is CompilerCacheManifest {
  if (!isRecord(value) || !Array.isArray(value.sources)) {
    return false;
  }
  return typeof value.version === "string"
    && typeof value.pipelineVersion === "string"
    && typeof value.graphHash === "string"
    && typeof value.sourceFingerprint === "string"
    && typeof value.configurationFingerprint === "string"
    && typeof value.passFingerprint === "string"
    // An older manifest passes here so that it is reported incompatible, not missing.
    && (value.version !== COMPILER_CACHE_VERSION || isDigestRecord(value.productDigests))
    && value.sources.every((source) =>
      isRecord(source)
      && typeof source.path === "string"
      && typeof source.kind === "string"
      && typeof source.digest === "string");
}

function isDigestRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((digest) => typeof digest === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFileError(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}
