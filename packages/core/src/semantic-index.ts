import {
  compareCodeUnits,
  normalizePath,
  repositoryIdentity,
  stableHash,
  stableStringify,
  type JsonObject,
  type NodeType,
  type RelationshipType,
  type SoftwareGraph,
  type SoftwareGraphEdge,
  type SoftwareGraphNode,
} from "./index";
import { CALL_SITES_METADATA_KEY } from "./call-sites";
import { ROUTE_DECLARATIONS_METADATA_KEY } from "./route-declarations";
import { isTestFile, isTestQuery, TEST_FILE_DEMOTION } from "./test-files";

export const SEMANTIC_INDEX_VERSION = "1.1.0";

export type SearchCategory =
  | "concept"
  | "symbol"
  | "feature"
  | "configuration"
  | "environment"
  | "route"
  | "entrypoint"
  | "repository";

export interface SemanticIndexRelationshipSummary {
  readonly incoming: Record<string, number>;
  readonly outgoing: Record<string, number>;
  readonly degree: number;
  readonly neighborIds: readonly string[];
  readonly neighborNames: readonly string[];
}

export interface SemanticIndexEntry {
  readonly stableId: string;
  readonly displayName: string;
  readonly normalizedName: string;
  readonly kind: NodeType;
  readonly module?: string | undefined;
  readonly package?: string | undefined;
  readonly namespace?: string | undefined;
  readonly framework?: string | undefined;
  readonly relationships: SemanticIndexRelationshipSummary;
  readonly aliases: readonly string[];
  readonly keywords: readonly string[];
  readonly filePath?: string | undefined;
  readonly folderPath?: string | undefined;
  readonly parentChain: readonly string[];
  readonly documentation?: string | undefined;
  readonly comments?: string | undefined;
  readonly importance: number;
  readonly usageFrequency: number;
  readonly architectureLayer: string;
  readonly isTest?: boolean | undefined;
}

export interface RepositoryVocabularyTerm {
  readonly term: string;
  readonly frequency: number;
  readonly nodeIds: readonly string[];
  readonly kinds: readonly NodeType[];
}

export interface SemanticIndexStatistics {
  readonly entries: number;
  readonly aliases: number;
  readonly keywords: number;
  readonly vocabulary: number;
  readonly graphHash: string;
}

export interface SemanticIndex {
  readonly version: string;
  readonly graphVersion: string;
  readonly graphHash: string;
  readonly repository: {
    readonly name: string;
    readonly root: string;
    readonly packageName?: string | undefined;
  };
  readonly entries: readonly SemanticIndexEntry[];
  readonly entryIds: readonly string[];
  readonly invertedIndex: Record<string, readonly string[]>;
  readonly vocabulary: readonly RepositoryVocabularyTerm[];
  readonly metadata: {
    readonly generatedAt: string;
    readonly deterministicHash: string;
    readonly statistics: SemanticIndexStatistics;
  };
}

export interface NormalizedIntent {
  readonly raw: string;
  readonly normalized: string;
  readonly tokens: readonly string[];
  readonly phrases: readonly string[];
  readonly expandedTerms: readonly string[];
}

export interface ScoreReason {
  readonly factor: string;
  readonly score: number;
  readonly evidence: string;
}

export interface SemanticCandidate {
  readonly nodeId: string;
  readonly stableId: string;
  readonly displayName: string;
  readonly kind: NodeType;
  readonly score: number;
  readonly confidence: number;
  readonly matchedTerms: readonly string[];
  readonly reasons: readonly ScoreReason[];
  readonly entry: SemanticIndexEntry;
}

export interface SemanticSearchResult {
  readonly query: string;
  readonly category: SearchCategory;
  readonly intent: NormalizedIntent;
  readonly matchedConcepts: readonly string[];
  readonly candidates: readonly SemanticCandidate[];
  readonly confidence: number;
  readonly recommendedCapability: string;
  readonly evidence: readonly string[];
  readonly latencyMs: number;
}

export interface SearchOptions {
  readonly category?: SearchCategory | undefined;
  readonly limit?: number | undefined;
  readonly kinds?: readonly NodeType[] | undefined;
  readonly packageScope?: string | undefined;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "i",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "use",
  "uses",
  "what",
  "when",
  "where",
  "which",
  "who",
  "with",
]);

const FRAMEWORK_SUFFIXES = new Set([
  "app",
  "application",
  "client",
  "config",
  "configuration",
  "controller",
  "dto",
  "entity",
  "factory",
  "guard",
  "handler",
  "hook",
  "interceptor",
  "middleware",
  "module",
  "pipe",
  "provider",
  "repository",
  "resolver",
  "route",
  "schema",
  "service",
  "store",
  "table",
  "type",
]);

const CATEGORY_TYPES: Record<SearchCategory, readonly NodeType[]> = {
  concept: [],
  symbol: ["Module", "Function", "Method", "Class", "Interface", "TypeAlias", "Enum", "Field", "Service", "Provider", "Controller", "Repository", "Resource", "Model", "Route"],
  feature: ["Route", "Controller", "Service", "Provider", "Module", "Package", "Repository", "Model", "Resource", "Class", "Interface", "TypeAlias", "Function", "Method", "Operation", "Configuration", "EnvironmentVariable", "Guard", "Permission", "Middleware"],
  configuration: ["Configuration", "EnvironmentVariable", "BuildTarget", "Script", "Task"],
  environment: ["EnvironmentVariable"],
  route: ["Route", "Operation", "Controller"],
  entrypoint: ["Route", "Operation", "Controller", "Function", "Method", "Module", "Script", "Task", "Application"],
  repository: ["Workspace", "Application", "Package", "Module", "Framework", "Dependency", "Configuration"],
};

const RELATIONSHIP_CAPABILITIES: readonly {
  readonly capability: string;
  readonly terms: readonly string[];
}[] = [
  { capability: "RequestTrace", terms: ["route", "request", "endpoint", "api", "handler", "controller", "login", "logout"] },
  { capability: "ConfigurationUsage", terms: ["config", "configuration", "setting", "environment", "env", "secret"] },
  { capability: "EnvironmentUsage", terms: ["env", "environment", "secret", "variable"] },
  { capability: "AuthenticationFlow", terms: ["auth", "authentication", "login", "signin", "jwt", "session", "token"] },
  { capability: "AuthorizationFlow", terms: ["authorization", "permission", "guard", "role", "policy", "authorize"] },
  { capability: "ImpactAnalysis", terms: ["remove", "delete", "change", "break", "impact", "depends", "dependent"] },
  { capability: "DependencyAnalysis", terms: ["dependency", "depends", "imports", "uses", "injects", "providers"] },
  { capability: "FeatureTouchpoints", terms: ["feature", "owner", "touchpoint", "where", "find", "locate"] },
];

const SEMANTIC_EXPANSIONS: Record<string, readonly string[]> = {
  api: ["route", "endpoint", "operation", "controller"],
  auth: ["authentication", "authorize", "authorization", "identity", "jwt", "login", "session", "signin", "token"],
  authentication: ["auth", "identity", "jwt", "login", "session", "signin", "token"],
  authorize: ["authorization", "permission", "guard"],
  authorization: ["authorize", "permission", "guard", "role", "policy"],
  average: ["averages", "aggregate", "aggregation", "mean", "statistics"],
  averages: ["average", "aggregate", "aggregation", "mean", "statistics"],
  batch: ["bulk", "group", "job", "pipeline", "data"],
  bulk: ["batch", "group", "job", "pipeline", "data"],
  config: ["configuration", "setting", "settings"],
  configuration: ["config", "setting", "settings"],
  controller: ["handler", "route", "endpoint"],
  data: ["resource", "payload", "record", "model"],
  database: ["db", "repository", "persistence", "prisma", "table"],
  db: ["database", "repository", "persistence", "table"],
  duration: ["time", "period", "interval", "sleep", "threshold"],
  endpoint: ["api", "route", "operation"],
  env: ["environment", "variable", "secret", "configuration"],
  environment: ["env", "variable", "secret", "configuration"],
  fhir: ["resource", "healthcare"],
  handler: ["controller", "route", "endpoint"],
  identity: ["auth", "authentication", "user", "session"],
  jwt: ["auth", "authentication", "token", "session"],
  login: ["auth", "authentication", "signin", "session", "jwt"],
  notification: ["notifications", "alert", "event", "message"],
  notifications: ["notification", "alert", "event", "message"],
  observation: ["observations", "signal", "metric", "measurement", "statistic", "fhir"],
  observations: ["observation", "signal", "metric", "measurement", "statistic", "fhir"],
  patient: ["resident", "user", "subject"],
  permission: ["authorization", "authorize", "guard", "role"],
  plan: ["definition", "resource", "fhir"],
  plandefinition: ["plan", "definition", "resource", "fhir"],
  provider: ["service", "injectable", "dependency"],
  repo: ["repository", "persistence", "database"],
  repository: ["repo", "persistence", "database"],
  resident: ["patient", "user", "subject"],
  route: ["api", "endpoint", "operation", "handler"],
  service: ["provider", "injectable", "dependency"],
  session: ["auth", "authentication", "login", "signin", "jwt"],
  signin: ["auth", "authentication", "login", "session"],
  sleep: ["duration", "threshold", "thresholds", "statistic", "statistics", "observation"],
  signal: ["signals", "metric", "measurement", "event"],
  signals: ["signal", "metric", "measurement", "event"],
  statistic: ["statistics", "average", "aggregate"],
  statistics: ["statistic", "average", "aggregate"],
  threshold: ["thresholds", "limit", "configuration", "setting"],
  thresholds: ["threshold", "limit", "configuration", "setting"],
  token: ["jwt", "auth", "authentication", "session"],
};

const SEMANTIC_METADATA_DEPTH_LIMIT = 3;
const SEMANTIC_METADATA_ARRAY_LIMIT = 12;
const SEMANTIC_METADATA_ENTRY_LIMIT = 24;
const SEMANTIC_METADATA_VALUES_LIMIT = 48;
const SEMANTIC_TEXT_LIMIT = 240;
const SEMANTIC_ALIAS_SOURCE_LIMIT = 16;
const SEMANTIC_ALIAS_LIMIT = 20;
const SEMANTIC_KEYWORD_LIMIT = 24;
const SEMANTIC_INVERTED_IDS_LIMIT = 160;
const SEMANTIC_VOCABULARY_IDS_LIMIT = 50;

const SEMANTIC_NOISE_TERMS = new Set([
  "0",
  "0s",
  "1",
  "1s",
  "2",
  "2s",
  "3",
  "3s",
  "4",
  "4s",
  "abstract",
  "abstracts",
  "active",
  "actives",
  "anies",
  "any",
  "async",
  "asyncs",
  "boolean",
  "booleans",
  "false",
  "falses",
  "number",
  "numbers",
  "parameter",
  "parameters",
  "static",
  "statics",
  "string",
  "strings",
  "true",
  "trues",
  "typeparameter",
  "typeparameters",
]);

const REPOSITORY_LOCAL_KIND_BOOSTS: Partial<Record<NodeType, number>> = {
  Service: 112,
  Controller: 92,
  Repository: 72,
  Route: 68,
  Operation: 64,
  Method: 62,
  Module: 58,
  Configuration: 58,
  Model: 56,
  Interface: 54,
  TypeAlias: 54,
  Class: 50,
  Function: 48,
  EnvironmentVariable: 44,
  Provider: 42,
};

const EXECUTABLE_CODE_KINDS = new Set<NodeType>(["Function", "Method", "Operation"]);
const EXECUTABLE_ACTION_TERMS = new Set([
  "add",
  "apply",
  "build",
  "calculate",
  "check",
  "compute",
  "convert",
  "create",
  "delete",
  "fetch",
  "find",
  "generate",
  "get",
  "handle",
  "load",
  "map",
  "parse",
  "persist",
  "read",
  "resolve",
  "save",
  "set",
  "trace",
  "transform",
  "update",
  "validate",
  "write",
]);
const EXECUTABLE_QUERY_TERMS = new Set(["code", "codes", "function", "functions", "method", "methods"]);
const LOCATION_QUERY_TERMS = new Set([
  "defined",
  "definition",
  "implemented",
  "implementation",
  "mapping",
  "mappings",
  "parameter",
  "parameters",
  "param",
  "params",
  "type",
  "types",
  "utility",
  "utilities",
  "util",
  "utils",
]);
const LOCATION_DOMAIN_NOISE_TERMS = new Set([
  "code",
  "defined",
  "definition",
  "implemented",
  "implementation",
  "mapping",
  "mappings",
  "parameter",
  "parameters",
  "param",
  "params",
  "service",
  "services",
  "type",
  "types",
  "utility",
  "utilities",
  "util",
  "utils",
]);
const DEFINITION_KINDS = new Set<NodeType>(["Module", "Class", "Interface", "TypeAlias", "Enum", "Model", "Field", "Resource"]);

const FRAMEWORK_PACKAGE_PATTERN = /@nestjs\/|@medplum\/|next\/dist|react\/|typescript\/lib|@types\/|@babel\/|@typescript-eslint\/|tslib|rxjs|zone\.js/i;

// One identifier, or a dotted name such as `Class.method`: entries with that exact name rank first.
const IDENTIFIER_QUERY = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
const EXACT_NAME_RANK = { caseSensitive: 0, caseInsensitive: 1, none: 2 } as const;

// The index is a pure function of the graph, and graphs are never mutated. Without this, the build, every
// capability engine and every MCP search rebuilt it from scratch: about 20 s on a 28,000-node graph.
const semanticIndexByGraph = new WeakMap<SoftwareGraph, SemanticIndex>();

export function createSemanticIndex(graph: SoftwareGraph): SemanticIndex {
  let index = semanticIndexByGraph.get(graph);
  if (!index) {
    index = withTokenCache(() => buildSemanticIndex(graph));
    semanticIndexByGraph.set(graph, index);
  }
  return index;
}

/** Makes createSemanticIndex(graph) return an index already built for this graph, such as one loaded from disk. */
export function rememberSemanticIndex(graph: SoftwareGraph, index: SemanticIndex): void {
  semanticIndexByGraph.set(graph, index);
}

function buildSemanticIndex(graph: SoftwareGraph): SemanticIndex {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const incoming = groupEdges(graph.edges, "to");
  const outgoing = groupEdges(graph.edges, "from");
  const entries = graph.nodes.map((node) => createEntry(graph, node, nodeById, incoming, outgoing)).sort(compareEntries);
  const invertedIndex = buildInvertedIndex(entries);
  const vocabulary = buildVocabulary(entries);
  const statistics: SemanticIndexStatistics = {
    entries: entries.length,
    aliases: sum(entries.map((entry) => entry.aliases.length)),
    keywords: sum(entries.map((entry) => entry.keywords.length)),
    vocabulary: vocabulary.length,
    graphHash: graph.metadata.deterministicHash,
  };
  const indexWithoutMetadata = {
    version: SEMANTIC_INDEX_VERSION,
    graphVersion: graph.version,
    graphHash: graph.metadata.deterministicHash,
    repository: {
      name: graph.repository.name,
      root: graph.repository.root,
      packageName: graph.repository.packageName,
    },
    entries,
    entryIds: entries.map((entry) => entry.stableId),
    invertedIndex,
    vocabulary,
    metadata: {
      generatedAt: "1970-01-01T00:00:00.000Z",
      deterministicHash: "",
      statistics,
    },
  } satisfies SemanticIndex;
  const deterministicHash = hashSemanticIndex(indexWithoutMetadata);

  return {
    ...indexWithoutMetadata,
    metadata: {
      ...indexWithoutMetadata.metadata,
      deterministicHash,
    },
  };
}

function hashSemanticIndex(index: Omit<SemanticIndex, "metadata"> & { readonly metadata: SemanticIndex["metadata"] }): string {
  const entryHashes = index.entries.map((entry) => stableHash(stableStringify(entry))).sort();
  const invertedHashes = Object.entries(index.invertedIndex)
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([term, ids]) => stableHash(stableStringify({ term, ids })));
  const vocabularyHashes = index.vocabulary
    .map((term) => stableHash(stableStringify(term)))
    .sort();

  return stableHash(stableStringify({
    version: index.version,
    graphVersion: index.graphVersion,
    graphHash: index.graphHash,
    repository: repositoryIdentity(index.repository),
    entryIds: index.entryIds,
    entries: {
      count: entryHashes.length,
      hashes: entryHashes,
    },
    invertedIndex: {
      count: invertedHashes.length,
      hashes: invertedHashes,
    },
    vocabulary: {
      count: vocabularyHashes.length,
      hashes: vocabularyHashes,
    },
    metadata: {
      generatedAt: index.metadata.generatedAt,
      statistics: index.metadata.statistics,
    },
  }));
}

/** An entry by its position in `entryIds`, or by stable id when it has no entry. */
type EntryRef = number | string;

/**
 * The index in the form it is written to disk. Postings, vocabulary node ids and neighbor ids refer to entries by
 * position in `entryIds` instead of repeating stable ids that average 70 characters, which halves the file and the
 * time to read it.
 */
export function encodeSemanticIndex(index: SemanticIndex): unknown {
  const position = new Map(index.entryIds.map((id, offset) => [id, offset] as const));
  const ref = (id: string): EntryRef => position.get(id) ?? id;
  return {
    ...index,
    entries: index.entries.map((entry) => ({
      ...entry,
      relationships: { ...entry.relationships, neighborIds: entry.relationships.neighborIds.map(ref) },
    })),
    invertedIndex: Object.fromEntries(Object.entries(index.invertedIndex).map(([term, ids]) => [term, ids.map(ref)])),
    vocabulary: index.vocabulary.map((term) => ({ ...term, nodeIds: term.nodeIds.map(ref) })),
  };
}

// Decoded indexes whose postings all point at an entry, so validation needn't look each of them up again: a large
// index holds millions of postings.
const indexesWithKnownPostings = new WeakSet<SemanticIndex>();

/** Reads an index parsed from disk: one written by encodeSemanticIndex, or an older one holding stable ids only. */
export function decodeSemanticIndex(stored: unknown): SemanticIndex {
  const { entryIds, entries, invertedIndex, vocabulary } = stored as {
    readonly entryIds: readonly string[];
    readonly entries: readonly { readonly stableId: string; readonly relationships: { readonly neighborIds: EntryRef[] } }[];
    readonly invertedIndex: Readonly<Record<string, EntryRef[]>>;
    readonly vocabulary: readonly { readonly nodeIds: EntryRef[] }[];
  };
  for (const entry of entries) {
    replaceOffsets(entry.relationships.neighborIds, entryIds);
  }
  let hasKnownPostings = entries.length === entryIds.length
    && entries.every((entry, offset) => entry.stableId === entryIds[offset]);
  for (const refs of Object.values(invertedIndex)) {
    const isEveryRefKnown = replaceOffsets(refs, entryIds);
    hasKnownPostings &&= isEveryRefKnown;
  }
  for (const term of vocabulary) {
    replaceOffsets(term.nodeIds, entryIds);
  }
  const index = stored as SemanticIndex;
  if (hasKnownPostings) {
    indexesWithKnownPostings.add(index);
  }
  return index;
}

/**
 * Turns offsets into stable ids in place, as a copy of millions of references costs more than the rest of decoding.
 * Returns whether all were offsets of an entry. One past the end becomes an id with no entry, which
 * validateSemanticIndex reports, so the index is rebuilt.
 */
function replaceOffsets(refs: EntryRef[], entryIds: readonly string[]): boolean {
  let isEveryRefKnown = true;
  for (let position = 0; position < refs.length; position += 1) {
    const ref = refs[position];
    const id = typeof ref === "number" ? entryIds[ref] : undefined;
    isEveryRefKnown &&= id !== undefined;
    if (typeof ref === "number") {
      refs[position] = id ?? `#${ref}`;
    }
  }
  return isEveryRefKnown;
}

export function validateSemanticIndex(index: SemanticIndex, graph?: SoftwareGraph): readonly string[] {
  const issues: string[] = [];
  if (index.version !== SEMANTIC_INDEX_VERSION) {
    issues.push(`Unsupported semantic index version ${index.version}.`);
  }
  if (graph && index.graphHash !== graph.metadata.deterministicHash) {
    issues.push("Semantic index graph hash does not match Software Graph hash.");
  }
  const seen = new Set<string>();
  for (const entry of index.entries) {
    if (seen.has(entry.stableId)) {
      issues.push(`Duplicate semantic index entry ${entry.stableId}.`);
    }
    seen.add(entry.stableId);
  }
  if (indexesWithKnownPostings.has(index)) {
    return issues.sort();
  }
  for (const [term, ids] of Object.entries(index.invertedIndex)) {
    for (const id of ids) {
      if (!seen.has(id)) {
        issues.push(`Inverted index term "${term}" references missing entry ${id}.`);
      }
    }
  }
  return issues.sort();
}

export function normalizeIntent(input: string): NormalizedIntent {
  const raw = input.trim();
  const tokens = tokenize(raw);
  const phrases = phraseVariants(raw, tokens);
  const expandedTerms = uniqueStrings([
    ...tokens,
    ...phrases,
    ...tokens.flatMap(expansionsFor),
    ...tokens.map(singularize),
    ...tokens.map(pluralize),
  ]);

  return {
    raw,
    normalized: normalizePhrase(raw),
    tokens,
    phrases,
    expandedTerms,
  };
}

export function resolveIntent(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return withTokenCache(() => resolveIntentUncached(index, query, options));
}

function resolveIntentUncached(index: SemanticIndex, query: string, options: SearchOptions): SemanticSearchResult {
  const startedAt = performanceNow();
  const category = options.category ?? "concept";
  const intent = normalizeIntent(query);
  const candidates = rankCandidates(index, intent, {
    ...options,
    category,
  });
  const confidence = candidates[0]?.confidence ?? 0;
  const matchedConcepts = uniqueStrings(candidates.flatMap((candidate) => candidate.matchedTerms)).slice(0, 20);

  return {
    query,
    category,
    intent,
    matchedConcepts,
    candidates,
    confidence,
    recommendedCapability: recommendCapability(intent, candidates, category),
    evidence: candidates.slice(0, 5).map((candidate) =>
      `${candidate.displayName} (${candidate.kind}) matched ${candidate.matchedTerms.join(", ") || "graph context"} with score ${candidate.score.toFixed(2)}.`,
    ),
    latencyMs: round(performanceNow() - startedAt, 3),
  };
}

export function findConcept(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "concept" });
}

export function findSymbol(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "symbol", kinds: options.kinds ?? CATEGORY_TYPES.symbol });
}

export function findFeature(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "feature", kinds: options.kinds ?? CATEGORY_TYPES.feature });
}

export function findConfiguration(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, {
    ...options,
    category: "configuration",
    kinds: options.kinds ?? CATEGORY_TYPES.configuration,
  });
}

export function findEnvironment(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "environment", kinds: options.kinds ?? CATEGORY_TYPES.environment });
}

export function findRoute(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "route", kinds: options.kinds ?? CATEGORY_TYPES.route });
}

export function findEntryPoint(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "entrypoint", kinds: options.kinds ?? CATEGORY_TYPES.entrypoint });
}

export function findRepositoryConcept(index: SemanticIndex, query: string, options: SearchOptions = {}): SemanticSearchResult {
  return resolveIntent(index, query, { ...options, category: "repository", kinds: options.kinds ?? CATEGORY_TYPES.repository });
}

function createEntry(
  graph: SoftwareGraph,
  node: SoftwareGraphNode,
  nodeById: ReadonlyMap<string, SoftwareGraphNode>,
  incoming: ReadonlyMap<string, readonly SoftwareGraphEdge[]>,
  outgoing: ReadonlyMap<string, readonly SoftwareGraphEdge[]>,
): SemanticIndexEntry {
  const incomingEdges = incoming.get(node.id) ?? [];
  const outgoingEdges = outgoing.get(node.id) ?? [];
  const neighbors = uniqueStrings([
    ...incomingEdges.map((edge) => edge.from),
    ...outgoingEdges.map((edge) => edge.to),
  ]);
  const neighborNodes = neighbors.map((id) => nodeById.get(id)).filter(isNode);
  const parentChain = parentChainFor(node, nodeById, incomingEdges);
  const aliasSource = aliasSourceValues(graph, node, neighborNodes, parentChain);
  const testPaths = graph.repository.testPaths;
  const aliases = generateAliases(aliasSource, node, testPaths);
  const keywords = generateKeywords(aliasSource, node, testPaths);
  const degree = incomingEdges.length + outgoingEdges.length;

  return withOptionalProperties({
    stableId: node.id,
    displayName: node.name,
    normalizedName: normalizePhrase(node.name),
    kind: node.type,
    relationships: {
      incoming: countEdgesByType(incomingEdges),
      outgoing: countEdgesByType(outgoingEdges),
      degree,
      neighborIds: neighbors,
      neighborNames: uniqueStrings(neighborNodes.map((neighbor) => neighbor.name)),
    },
    aliases,
    keywords,
    parentChain,
    importance: nodeImportance(node, degree, incomingEdges.length),
    usageFrequency: incomingEdges.length,
    architectureLayer: architectureLayer(node),
  }, {
    module: containingName(parentChain, "Module"),
    package: node.package ?? stringMetadata(node.metadata, "package") ?? stringMetadata(node.metadata, "packageName"),
    namespace: stringMetadata(node.metadata, "namespace"),
    framework: stringMetadata(node.metadata, "framework") ?? frameworkFromNeighbors(neighborNodes),
    filePath: node.file ? normalizePath(node.file) : undefined,
    folderPath: node.file ? folderPath(node.file) : undefined,
    documentation: deterministicDocumentation(node.metadata),
    comments: deterministicComments(node.metadata),
    isTest: isTestFile(node.file, testPaths) || undefined,
  });
}

function aliasSourceValues(
  graph: SoftwareGraph,
  node: SoftwareGraphNode,
  neighbors: readonly SoftwareGraphNode[],
  parentChain: readonly string[],
): readonly string[] {
  const metadataValues = metadataTextValues(node.metadata);
  const routeValues = routeTextValues(node);
  const envValues = node.type === "EnvironmentVariable" ? [node.name, node.id.replace(/^env:/, "")] : [];

  return uniqueStrings([
    node.id,
    node.name,
    node.file ?? "",
    node.package ?? "",
    ...parentChain,
    ...routeValues,
    ...envValues,
    ...neighbors.slice(0, 16).map((neighbor) => neighbor.name),
    ...neighbors.slice(0, 16).map((neighbor) => neighbor.id),
    ...metadataValues,
  ].filter(Boolean)).slice(0, SEMANTIC_ALIAS_SOURCE_LIMIT);
}

function generateAliases(
  values: readonly string[],
  node: SoftwareGraphNode,
  testPaths: readonly string[] | undefined,
): readonly string[] {
  const aliases = new Set<string>();
  const primaryTokens = new Set(tokenize(node.name));
  for (const value of values) {
    const tokens = tokenize(value);
    const normalized = normalizePhrase(value);
    if (normalized) {
      aliases.add(normalized);
    }
    if (tokens.length > 0) {
      aliases.add(tokens.join(" "));
      aliases.add(tokens.join(""));
      aliases.add(tokens.join("-"));
      aliases.add(tokens.join("_"));
      const withoutSuffix = stripFrameworkSuffix(tokens);
      if (withoutSuffix.length > 0 && withoutSuffix.length !== tokens.length) {
        aliases.add(withoutSuffix.join(" "));
        aliases.add(withoutSuffix.join(""));
      }
      for (const token of tokens) {
        if (isSemanticNoiseTerm(token)) {
          continue;
        }
        aliases.add(token);
        aliases.add(singularize(token));
        aliases.add(pluralize(token));
        if (primaryTokens.has(token)) {
          for (const expansion of expansionsFor(token)) {
            aliases.add(expansion);
          }
        }
      }
    }
  }

  for (const typeAlias of aliasesForNodeType(node.type)) {
    aliases.add(typeAlias);
  }
  if (isDtoLikeNode(node)) {
    aliases.add("dto");
    aliases.add("data transfer object");
    aliases.add("contract");
    aliases.add("payload");
  }
  if (isTestFile(node.file, testPaths)) {
    aliases.add("test");
    aliases.add("spec");
    aliases.add("coverage");
  }
  if (isFeatureModuleNode(node)) {
    aliases.add("feature");
    aliases.add("feature module");
  }

  // Sorted before the noise check, which can then stop at the limit: it was most of this function's time.
  const kept: string[] = [];
  for (const alias of uniqueStrings([...aliases].filter((alias) => alias.length > 1))) {
    if (!isNoisySemanticAlias(alias)) {
      kept.push(alias);
      if (kept.length === SEMANTIC_ALIAS_LIMIT) {
        break;
      }
    }
  }
  return kept;
}

function generateKeywords(
  values: readonly string[],
  node: SoftwareGraphNode,
  testPaths: readonly string[] | undefined,
): readonly string[] {
  const keywords = new Set<string>();
  for (const value of values) {
    for (const token of tokenize(value)) {
      if (isSemanticNoiseTerm(token)) {
        continue;
      }
      keywords.add(token);
      keywords.add(singularize(token));
    }
  }
  keywords.add(node.type.toLowerCase());
  for (const alias of aliasesForNodeType(node.type)) {
    keywords.add(alias);
  }
  if (isDtoLikeNode(node)) {
    keywords.add("dto");
    keywords.add("contract");
    keywords.add("payload");
  }
  if (isTestFile(node.file, testPaths)) {
    keywords.add("test");
    keywords.add("spec");
  }
  if (isFeatureModuleNode(node)) {
    keywords.add("feature");
  }
  return uniqueStrings([...keywords]
    .filter((keyword) => keyword.length > 1)
    .filter((keyword) => !isSemanticNoiseTerm(keyword)))
    .slice(0, SEMANTIC_KEYWORD_LIMIT);
}

function buildInvertedIndex(entries: readonly SemanticIndexEntry[]): Record<string, readonly string[]> {
  const inverted = new Map<string, Set<string>>();
  for (const entry of entries) {
    // Terms are already trimmed, and their order can't change a bucket: each entry only adds its own id.
    for (const term of new Set([entry.normalizedName, ...entry.aliases, ...entry.keywords])) {
      addInverted(inverted, term, entry.stableId);
      for (const token of tokenize(term)) {
        addInverted(inverted, token, entry.stableId);
      }
    }
  }

  return Object.fromEntries(
    [...inverted.entries()]
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([term, ids]) => [term, [...ids].sort()] as const),
  );
}

function buildVocabulary(entries: readonly SemanticIndexEntry[]): readonly RepositoryVocabularyTerm[] {
  const terms = new Map<string, { count: number; nodeIds: Set<string>; kinds: Set<NodeType> }>();
  for (const entry of entries) {
    for (const term of new Set([...entry.keywords, ...entry.aliases.filter((alias) => !alias.includes(" "))])) {
      if (term.length < 2 || STOP_WORDS.has(term)) {
        continue;
      }
      if (isSemanticNoiseTerm(term)) {
        continue;
      }
      const current = terms.get(term) ?? { count: 0, nodeIds: new Set<string>(), kinds: new Set<NodeType>() };
      current.count += 1;
      if (current.nodeIds.size < SEMANTIC_VOCABULARY_IDS_LIMIT) {
        current.nodeIds.add(entry.stableId);
      }
      current.kinds.add(entry.kind);
      terms.set(term, current);
    }
  }

  return [...terms.entries()]
    .map(([term, value]) => ({
      term,
      frequency: value.count,
      nodeIds: [...value.nodeIds].sort(),
      kinds: [...value.kinds].sort(),
    }))
    .sort((left, right) => right.frequency - left.frequency || compareCodeUnits(left.term, right.term));
}

function rankCandidates(
  index: SemanticIndex,
  intent: NormalizedIntent,
  options: SearchOptions & { readonly category: SearchCategory },
): readonly SemanticCandidate[] {
  const isIdentifierQuery = IDENTIFIER_QUERY.test(intent.raw);
  const candidateIds = isIdentifierQuery
    ? uniqueStrings([...candidateIdsFor(index, intent), ...entryIdsNamed(index, intent.raw)])
    : candidateIdsFor(index, intent);
  const entryById = entriesById(index);
  const kinds = options.kinds?.length ? new Set(options.kinds) : categoryTypeSet(options.category);
  const candidates = candidateIds
    .map((id) => entryById.get(id))
    .filter(isEntry)
    .filter((entry) => includeEntryForCategory(entry, intent, options.category))
    .filter((entry) => !kinds || kinds.has(entry.kind))
    .filter((entry) => !options.packageScope || entry.package === options.packageScope || entry.filePath?.startsWith(options.packageScope))
    .map((entry) => scoreEntry(entry, intent, options.category))
    .filter((candidate) => candidate.score > 0 || hasExactName(candidate.entry, intent.raw))
    .sort(compareCandidates);
  const ranked = isIdentifierQuery ? exactNamesFirst(candidates, intent.raw) : candidates;

  return calibrateCandidateConfidences(ranked, intent, options.category).slice(0, options.limit ?? 20);
}

// Stable, so score order holds within each rank.
function exactNamesFirst(candidates: readonly SemanticCandidate[], identifier: string): readonly SemanticCandidate[] {
  return candidates
    .map((candidate) => ({ candidate, rank: exactNameRank(candidate.entry, identifier) }))
    .sort((left, right) => left.rank - right.rank)
    .map(({ candidate }) => candidate);
}

function exactNameRank(entry: SemanticIndexEntry, identifier: string): number {
  const names = entryNames(entry);
  if (names.includes(identifier)) {
    return EXACT_NAME_RANK.caseSensitive;
  }
  const lowerCaseIdentifier = identifier.toLowerCase();
  return names.some((name) => name.toLowerCase() === lowerCaseIdentifier) ? EXACT_NAME_RANK.caseInsensitive : EXACT_NAME_RANK.none;
}

export function hasExactName(entry: SemanticIndexEntry, query: string): boolean {
  return IDENTIFIER_QUERY.test(query) && exactNameRank(entry, query) !== EXACT_NAME_RANK.none;
}

// The names the query package resolves exactly: the qualified name, and a member's bare name.
function entryNames(entry: SemanticIndexEntry): readonly string[] {
  return entry.kind === "Method" || entry.kind === "Field"
    ? [entry.displayName, entry.displayName.slice(entry.displayName.lastIndexOf(".") + 1)]
    : [entry.displayName];
}

// The inverted index caps its buckets and skips stop words, so it can miss an exact name.
function entryIdsNamed(index: SemanticIndex, identifier: string): readonly string[] {
  let idsByName = entryIdsByLowerCaseNameByIndex.get(index);
  if (!idsByName) {
    const collected = new Map<string, string[]>();
    for (const entry of index.entries) {
      for (const name of entryNames(entry)) {
        const key = name.toLowerCase();
        const ids = collected.get(key);
        if (ids) {
          ids.push(entry.stableId);
        } else {
          collected.set(key, [entry.stableId]);
        }
      }
    }
    idsByName = collected;
    entryIdsByLowerCaseNameByIndex.set(index, idsByName);
  }
  return idsByName.get(identifier.toLowerCase()) ?? [];
}

function candidateIdsFor(index: SemanticIndex, intent: NormalizedIntent): readonly string[] {
  const ids = new Set<string>();
  const terms = uniqueStrings([intent.normalized, ...intent.phrases, ...intent.tokens, ...intent.expandedTerms]);
  for (const term of terms) {
    for (const id of index.invertedIndex[term] ?? []) {
      ids.add(id);
    }
  }
  for (const id of repositoryVocabularyCandidateIds(index, terms)) {
    ids.add(id);
  }

  for (const id of priorityFuzzyCandidateIds(index, intent)) {
    ids.add(id);
  }

  // Fuzzy matches are taken in id order, only the first 250 when other candidates exist, so the scan walks the
  // entries in that order and stops there instead of testing all of them.
  const fuzzyLimit = ids.size > 0 ? 250 : Infinity;
  const fuzzyIds: string[] = [];
  for (const entry of entriesInIdOrder(index)) {
    if (fuzzyEntryMatch(entry, intent)) {
      fuzzyIds.push(entry.stableId);
      if (fuzzyIds.length === fuzzyLimit) {
        break;
      }
    }
  }

  if (ids.size > 0) {
    for (const id of fuzzyIds) {
      ids.add(id);
    }
    return [...expandCandidateIds(index, intent, [...ids])].sort();
  }
  return [...expandCandidateIds(index, intent, fuzzyIds)].sort();
}

// Per-index lookups that every query needed and rebuilt from all entries.
const entryByIdByIndex = new WeakMap<SemanticIndex, ReadonlyMap<string, SemanticIndexEntry>>();
const entriesInIdOrderByIndex = new WeakMap<SemanticIndex, readonly SemanticIndexEntry[]>();
const entryIdsByLowerCaseNameByIndex = new WeakMap<SemanticIndex, ReadonlyMap<string, readonly string[]>>();

function entriesById(index: SemanticIndex): ReadonlyMap<string, SemanticIndexEntry> {
  let byId = entryByIdByIndex.get(index);
  if (!byId) {
    byId = new Map(index.entries.map((entry) => [entry.stableId, entry] as const));
    entryByIdByIndex.set(index, byId);
  }
  return byId;
}

/** Entries by stable id in UTF-16 code unit order, the order of a default sort() of the ids. */
function entriesInIdOrder(index: SemanticIndex): readonly SemanticIndexEntry[] {
  let ordered = entriesInIdOrderByIndex.get(index);
  if (!ordered) {
    ordered = [...index.entries].sort((left, right) =>
      left.stableId < right.stableId ? -1 : left.stableId > right.stableId ? 1 : 0);
    entriesInIdOrderByIndex.set(index, ordered);
  }
  return ordered;
}

// normalizedName is tokenize(displayName).join(" "), and tokens hold no spaces, so this is tokenize(displayName)
// without running the tokenizer over every entry on every query.
function displayNameTokens(entry: SemanticIndexEntry): readonly string[] {
  return entry.normalizedName ? entry.normalizedName.split(" ") : [];
}

function priorityFuzzyCandidateIds(index: SemanticIndex, intent: NormalizedIntent): readonly string[] {
  const queryTerms = new Set(intent.tokens.map(singularize).flatMap((term) => relatedLocationTerms(term)));
  const queryCompact = compactTokenString(intent.raw);
  return index.entries
    .filter((entry) => {
      const singularNameTokens = displayNameTokens(entry).map(singularize);
      const nameTerms = singularNameTokens.filter((term) => term.length > 1);
      const meaningfulNameTerms = nameTerms.filter((term) => !["src", "ts"].includes(term));
      if (meaningfulNameTerms.length > 0 && meaningfulNameTerms.every((term) => queryTerms.has(term))) {
        return true;
      }
      const compactName = singularNameTokens.join("");
      return compactName.length >= 6 && queryCompact.includes(compactName);
    })
    .map((entry) => entry.stableId)
    .sort();
}

function repositoryVocabularyCandidateIds(index: SemanticIndex, terms: readonly string[]): readonly string[] {
  const termSet = new Set(terms);
  const ids = new Set<string>();
  for (const vocabularyTerm of index.vocabulary) {
    if (termSet.has(vocabularyTerm.term)) {
      for (const id of vocabularyTerm.nodeIds) {
        ids.add(id);
      }
    }
  }
  for (const vocabularyTerm of index.vocabulary) {
    if (ids.size >= 300) {
      break;
    }
    if (!termSet.has(vocabularyTerm.term) && vocabularyTerm.term.length > 3 && terms.some((term) => term.length > 3 && (term.includes(vocabularyTerm.term) || vocabularyTerm.term.includes(term)))) {
      for (const id of vocabularyTerm.nodeIds.slice(0, 20)) {
        ids.add(id);
      }
    }
  }
  return [...ids].sort();
}

function expandCandidateIds(index: SemanticIndex, intent: NormalizedIntent, seedIds: readonly string[]): readonly string[] {
  const ids = new Set(seedIds);
  const entryById = entriesById(index);
  for (const id of seedIds.slice(0, 300)) {
    const entry = entryById.get(id);
    if (!entry || semanticFeatureAgreement(entry, intent) < 0.35) {
      continue;
    }
    for (const neighborId of entry.relationships.neighborIds) {
      const neighbor = entryById.get(neighborId);
      if (!neighbor) {
        continue;
      }
      if (semanticFeatureAgreement(neighbor, intent) >= 0.25 || architectureAgreementConfidence(neighbor, "feature") >= 0.75) {
        ids.add(neighborId);
      }
    }
  }
  return [...ids];
}

function scoreEntry(entry: SemanticIndexEntry, intent: NormalizedIntent, category: SearchCategory): SemanticCandidate {
  const reasons: ScoreReason[] = [];
  const matchedTerms = new Set<string>();
  const entryTerms = new Set([entry.normalizedName, ...entry.aliases, ...entry.keywords]);
  const normalizedId = normalizePhrase(entry.stableId);

  addScore(reasons, "exact-symbol", intent.raw === entry.stableId ? 1000 : 0, entry.stableId);
  if (intent.raw === entry.stableId) {
    matchedTerms.add(entry.stableId);
  }

  if (entry.normalizedName === intent.normalized || normalizedId === intent.normalized) {
    addScore(reasons, "exact-normalized-name", 500, entry.displayName);
    matchedTerms.add(intent.normalized);
  }

  if (entry.aliases.includes(intent.normalized)) {
    addScore(reasons, "exact-alias", 420, intent.normalized);
    matchedTerms.add(intent.normalized);
  }

  const nameTokens = displayNameTokens(entry);
  if (nameTokens.length > 0 && nameTokens.every((token) => intent.expandedTerms.includes(token))) {
    addScore(reasons, "complete-name-token-match", 260, nameTokens.join(", "));
    for (const token of nameTokens) {
      matchedTerms.add(token);
    }
  }

  for (const phrase of intent.phrases) {
    if (entry.aliases.includes(phrase) || entry.normalizedName === phrase) {
      addScore(reasons, "phrase-match", 180, phrase);
      matchedTerms.add(phrase);
    } else if (phrase.length > 2 && [...entryTerms].some((term) => term.includes(phrase) || phrase.includes(term))) {
      addScore(reasons, "partial-phrase-match", 80, phrase);
      matchedTerms.add(phrase);
    }
  }

  const tokenMatches = intent.tokens.filter((token) => entryTerms.has(token) || entryTerms.has(singularize(token)));
  for (const token of tokenMatches) {
    matchedTerms.add(token);
  }
  addScore(reasons, "token-overlap", tokenMatches.length * 55, tokenMatches.join(", "));

  const expandedMatches = intent.expandedTerms
    .filter((term) => !intent.tokens.includes(term))
    .filter((term) => entryTerms.has(term));
  for (const term of expandedMatches) {
    matchedTerms.add(term);
  }
  addScore(reasons, "intent-expansion", expandedMatches.length * 32, expandedMatches.join(", "));

  const relationshipMatches = intent.expandedTerms
    .filter((term) => entry.relationships.neighborNames.some((name) => tokenize(name).includes(term)));
  addScore(reasons, "relationship-context", Math.min(120, relationshipMatches.length * 18), relationshipMatches.join(", "));

  const semanticSimilarity = semanticSimilarityConfidence(entry, intent);
  addScore(reasons, "semantic-similarity", semanticSimilarity * 140, `${Math.round(semanticSimilarity * 100)}% lexical/semantic coverage`);

  const featureAgreement = semanticFeatureAgreement(entry, intent);
  addScore(reasons, "feature-agreement", featureAgreement * 120, `${Math.round(featureAgreement * 100)}% repository feature agreement`);

  const queryCoverage = originalQueryCoverage(entry, intent);
  addScore(reasons, "query-token-coverage", queryCoverage.ratio * 110, `${Math.round(queryCoverage.ratio * 100)}% original query token coverage`);
  addScore(reasons, "executable-action-match", executableActionBoostFor(entry, intent, queryCoverage), "executable symbol matches action-oriented code query");
  addScore(reasons, "file-location-match", fileLocationBoostFor(entry, intent, category, queryCoverage), "file path and definition intent match query");

  const architectureAgreement = architectureAgreementConfidence(entry, category);
  addScore(reasons, "architecture-agreement", architectureAgreement * 90, `${entry.kind} agreement for ${category}`);

  const categoryBoost = categoryBoostFor(entry, category);
  addScore(reasons, "architecture-layer", categoryBoost, `${entry.kind} in ${entry.architectureLayer}`);

  addScore(reasons, "feature-owner", featureOwnerBoostFor(entry, category), `${entry.displayName} owns repository feature behavior`);
  addScore(reasons, "graph-importance", Math.min(90, entry.importance * 18), `degree ${entry.relationships.degree}`);
  addScore(reasons, "usage-frequency", Math.min(60, entry.usageFrequency * 8), `${entry.usageFrequency} incoming edges`);
  addScore(reasons, "repository-locality", repositoryLocalityBoost(entry), repositoryLocalityEvidence(entry));

  const penalty = repositoryRankingPenalty(entry) + queryCoverage.missing.length * 120 + semanticFeaturePenalty(entry, intent);
  const testDemotion = entry.isTest && !isTestQuery(intent.raw) ? TEST_FILE_DEMOTION : 0;
  const score = Math.max(0, reasons.reduce((total, reason) => total + reason.score, 0) - penalty - testDemotion);
  const returnedReasons = [
    ...reasons,
    ...(penalty > 0 ? [{ factor: "repository-noise-demotion", score: -penalty, evidence: repositoryNoiseEvidence(entry, queryCoverage.missing) }] : []),
    ...(testDemotion > 0 ? [{ factor: "test-file-demotion", score: -testDemotion, evidence: `${entry.filePath ?? entry.displayName} is a test file` }] : []),
  ];
  return {
    nodeId: entry.stableId,
    stableId: entry.stableId,
    displayName: entry.displayName,
    kind: entry.kind,
    score: round(score, 3),
    confidence: round(confidenceFromCandidateSignals(entry, intent, category, score), 3),
    matchedTerms: uniqueStrings([...matchedTerms]),
    reasons: returnedReasons.filter((reason) => reason.score !== 0).sort(compareReasons),
    entry,
  };
}

function calibrateCandidateConfidences(
  candidates: readonly SemanticCandidate[],
  intent: NormalizedIntent,
  category: SearchCategory,
): readonly SemanticCandidate[] {
  if (candidates.length === 0) {
    return candidates;
  }
  const topScore = candidates[0]?.score ?? 0;
  const secondScore = candidates[1]?.score ?? 0;
  const closeAlternatives = candidates.filter((candidate, index) =>
    index > 0 && isPlausibleAlternative(candidate, topScore, secondScore)
  );

  return candidates.map((candidate, index) => {
    const baseConfidence = confidenceFromCandidateSignals(candidate.entry, intent, category, candidate.score);
    const ratio = topScore > 0 ? Math.min(1, candidate.score / topScore) : 0;
    const confidence = round(calibratedConfidenceCap(candidate, baseConfidence * (index === 0 ? 1 : ratio), {
      index,
      topScore,
      secondScore,
      closeAlternatives,
      intent,
      category,
    }), 3);
    const reasons: ScoreReason[] = [
      ...candidate.reasons,
      {
        factor: "confidence-calibration",
        score: round(confidence * 100),
        evidence: confidenceCalibrationEvidence(candidate.entry, confidence, closeAlternatives.length),
      },
    ];
    if (index === 0 && closeAlternatives.length > 0) {
      reasons.push({
        factor: "ambiguity-calibration",
        score: -Math.min(30, closeAlternatives.length * 8),
        evidence: `${closeAlternatives.length} plausible alternative seed(s) were retained.`,
      });
    }
    return {
      ...candidate,
      confidence,
      reasons: reasons.filter((reason) => reason.score !== 0).sort(compareReasons),
    };
  });
}

function calibratedConfidenceCap(
  candidate: SemanticCandidate,
  confidence: number,
  context: {
    readonly index: number;
    readonly topScore: number;
    readonly secondScore: number;
    readonly closeAlternatives: readonly SemanticCandidate[];
    readonly intent: NormalizedIntent;
    readonly category: SearchCategory;
  },
): number {
  let capped = Math.max(0, Math.min(1, confidence));
  const isExact = candidate.reasons.some((reason) => reason.factor === "exact-symbol" || reason.factor === "exact-normalized-name") ||
    hasExactName(candidate.entry, context.intent.raw);
  const scoreGap = context.topScore - context.secondScore;

  if (isExternalOrFrameworkEntry(candidate.entry)) {
    capped = Math.min(capped, hasRepositoryLocalAlternative(context.closeAlternatives) ? 0.52 : 0.58);
  }
  if (isGenericUtilityEntry(candidate.entry) && !isExact) {
    capped = Math.min(capped, 0.72);
  }
  if (context.closeAlternatives.length > 0 && !isExact) {
    capped = Math.min(capped, Math.max(0.72, 0.9 - context.closeAlternatives.length * 0.06));
  }
  if (context.index === 0 && scoreGap > 0 && scoreGap < 45 && !isExact) {
    capped = Math.min(capped, 0.78);
  } else if (context.index === 0 && scoreGap > 0 && scoreGap < 90 && !isExact) {
    capped = Math.min(capped, 0.86);
  }
  if (context.intent.tokens.length >= 2 && originalTokenCoverage(candidate.entry, context.intent) < 0.5 && !isExact) {
    capped = Math.min(capped, 0.62);
  }
  if (context.index > 0) {
    capped = Math.min(capped, 0.84);
  }
  if (context.category === "feature" && architectureAgreementConfidence(candidate.entry, context.category) < 0.4 && !isExact) {
    capped = Math.min(capped, 0.6);
  }
  return capped;
}

function isPlausibleAlternative(candidate: SemanticCandidate, topScore: number, secondScore: number): boolean {
  return candidate.score >= Math.max(secondScore, topScore - 90) || candidate.score >= topScore * 0.84;
}

function hasRepositoryLocalAlternative(candidates: readonly SemanticCandidate[]): boolean {
  return candidates.some((candidate) => isRepositoryLocalEntry(candidate.entry));
}

function confidenceCalibrationEvidence(entry: SemanticIndexEntry, confidence: number, alternativeCount: number): string {
  const locality = isRepositoryLocalEntry(entry) ? "repository-local" : "external/framework";
  const ambiguity = alternativeCount > 0 ? ` with ${alternativeCount} plausible alternative(s)` : "";
  return `${locality} ${entry.kind} calibrated to ${confidence.toFixed(3)}${ambiguity}`;
}

function confidenceFromCandidateSignals(
  entry: SemanticIndexEntry,
  intent: NormalizedIntent,
  category: SearchCategory,
  score: number,
): number {
  const semantic = semanticSimilarityConfidence(entry, intent);
  const locality = repositoryLocalityConfidence(entry);
  const architecture = architectureAgreementConfidence(entry, category);
  const feature = semanticFeatureAgreement(entry, intent);
  const connectivity = graphConnectivityConfidence(entry);
  const scoreConfidence = Math.min(1, score / 760);
  const confidence =
    semantic * 0.32 +
    locality * 0.22 +
    architecture * 0.16 +
    feature * 0.16 +
    connectivity * 0.08 +
    scoreConfidence * 0.06;
  const exact = entry.normalizedName === intent.normalized || normalizePhrase(entry.stableId) === intent.normalized || entry.aliases.includes(intent.normalized);
  return exact ? Math.max(confidence, isRepositoryLocalEntry(entry) ? 0.78 : 0.55) : confidence;
}

function semanticSimilarityConfidence(entry: SemanticIndexEntry, intent: NormalizedIntent): number {
  const entryTerms = new Set([entry.normalizedName, ...entry.aliases, ...entry.keywords]);
  if (!intent.normalized) {
    return 0;
  }
  if (entry.normalizedName === intent.normalized || entry.aliases.includes(intent.normalized) || normalizePhrase(entry.stableId) === intent.normalized) {
    return 1;
  }
  const originalCoverage = originalTokenCoverage(entry, intent);
  const expandedTerms = intent.expandedTerms.filter((term) => !intent.tokens.includes(term));
  const expandedCoverage = expandedTerms.length === 0
    ? 0
    : expandedTerms.filter((term) => entryTerms.has(term)).length / expandedTerms.length;
  const phraseCoverage = intent.phrases.some((phrase) => entryTerms.has(phrase))
    ? 0.9
    : intent.phrases.some((phrase) => [...entryTerms].some((term) => term.includes(phrase) || phrase.includes(term)))
      ? 0.55
      : 0;
  return Math.min(1, Math.max(phraseCoverage, originalCoverage * 0.78 + expandedCoverage * 0.22));
}

function originalTokenCoverage(entry: SemanticIndexEntry, intent: NormalizedIntent): number {
  if (intent.tokens.length === 0) {
    return 0;
  }
  const entryTerms = new Set([entry.normalizedName, ...entry.aliases, ...entry.keywords]);
  const searchableText = featureTextOf(entry).lowerText;
  const matches = intent.tokens.filter((token) =>
    entryTerms.has(token) ||
    entryTerms.has(singularize(token)) ||
    searchableText.includes(token)
  );
  return matches.length / intent.tokens.length;
}

function originalQueryCoverage(
  entry: SemanticIndexEntry,
  intent: NormalizedIntent,
): { readonly matched: readonly string[]; readonly missing: readonly string[]; readonly ratio: number } {
  const required = uniqueStrings(intent.tokens.map((token) => singularize(token)).filter((token) => token.length > 2));
  if (required.length === 0) {
    return { matched: [], missing: [], ratio: 1 };
  }
  const entryTerms = new Set([entry.normalizedName, ...entry.aliases, ...entry.keywords].flatMap((term) => tokenize(term).map(singularize)));
  const searchableTerms = featureTextOf(entry).tokenStems;
  const matched = required.filter((term) => entryTerms.has(term) || searchableTerms.has(term));
  const missing = required.filter((term) => !matched.includes(term));
  return { matched, missing, ratio: matched.length / required.length };
}

function semanticFeatureAgreement(entry: SemanticIndexEntry, intent: NormalizedIntent): number {
  if (intent.tokens.length === 0) {
    return 0;
  }
  const featureTerms = featureTextOf(entry).tokens;
  const original = intent.tokens.filter((token) => featureTerms.has(token) || featureTerms.has(singularize(token))).length / intent.tokens.length;
  const expanded = intent.expandedTerms.length === 0
    ? 0
    : intent.expandedTerms.filter((term) => featureTerms.has(term)).length / intent.expandedTerms.length;
  return Math.min(1, original * 0.82 + expanded * 0.18);
}

function semanticFeaturePenalty(entry: SemanticIndexEntry, intent: NormalizedIntent): number {
  const required = new Set(intent.tokens.map(singularize));
  const terms = featureTextOf(entry).tokenStems;
  let penalty = 0;
  if (required.has("threshold") && !terms.has("threshold")) {
    penalty += 130;
  }
  if (required.has("threshold") && (terms.has("statistic") || terms.has("observation")) && !terms.has("threshold")) {
    penalty += 220;
  }
  if (required.has("duration") && required.has("sleep") && !terms.has("duration")) {
    penalty += 80;
  }
  return penalty;
}

function executableActionBoostFor(
  entry: SemanticIndexEntry,
  intent: NormalizedIntent,
  queryCoverage: ReturnType<typeof originalQueryCoverage>,
): number {
  if (!EXECUTABLE_CODE_KINDS.has(entry.kind)) {
    return 0;
  }
  const queryTerms = uniqueStrings(intent.tokens.map(singularize));
  const actionMatches = queryTerms.filter((term) => EXECUTABLE_ACTION_TERMS.has(term));
  if (actionMatches.length === 0) {
    return 0;
  }
  const asksForCode = queryTerms.some((term) => EXECUTABLE_QUERY_TERMS.has(term));
  const domainTerms = queryTerms.filter((term) =>
    term.length > 2 &&
    !EXECUTABLE_ACTION_TERMS.has(term) &&
    !EXECUTABLE_QUERY_TERMS.has(term)
  );
  if (!asksForCode && domainTerms.length === 0) {
    return 0;
  }

  const executableTerms = new Set(tokenize([
    entry.stableId,
    entry.displayName,
    entry.normalizedName,
    entry.filePath ?? "",
    entry.documentation ?? "",
    entry.comments ?? "",
  ].join(" ")).map(singularize));
  const executableActionMatches = actionMatches.filter((term) => executableTerms.has(term));
  if (executableActionMatches.length === 0) {
    return 0;
  }

  const coveredDomainTerms = domainTerms.filter((term) =>
    executableTerms.has(term) ||
    queryCoverage.matched.includes(term)
  );
  const domainCoverage = domainTerms.length === 0 ? 1 : coveredDomainTerms.length / domainTerms.length;
  if (domainCoverage < 0.45) {
    return 0;
  }

  const codeIntentBoost = asksForCode ? 40 : 0;
  return Math.min(260, 105 + codeIntentBoost + executableActionMatches.length * 45 + coveredDomainTerms.length * 20);
}

function fileLocationBoostFor(
  entry: SemanticIndexEntry,
  intent: NormalizedIntent,
  category: SearchCategory,
  queryCoverage: ReturnType<typeof originalQueryCoverage>,
): number {
  if (!isRepositoryLocalEntry(entry) || !hasFileLocationIntent(intent)) {
    return 0;
  }

  const queryTerms = uniqueStrings(intent.tokens.map(singularize));
  const entryTerms = fileLocationTerms(entry);
  const domainTerms = queryTerms.filter((term) =>
    term.length > 2 &&
    !LOCATION_DOMAIN_NOISE_TERMS.has(term)
  );
  const matchedDomainTerms = domainTerms.filter((term) => relatedLocationTerms(term).some((related) => entryTerms.has(related)));
  const domainCoverage = domainTerms.length === 0 ? 0 : matchedDomainTerms.length / domainTerms.length;
  const stemMatch = fileStemMatchesIntent(entry, intent);
  const locationTermMatches = queryTerms.filter((term) => LOCATION_QUERY_TERMS.has(term) && relatedLocationTerms(term).some((related) => entryTerms.has(related)));

  if (!stemMatch && matchedDomainTerms.length < 2 && locationTermMatches.length === 0) {
    return 0;
  }

  let score = matchedDomainTerms.length * 34 + domainCoverage * 90 + locationTermMatches.length * 24;
  if (stemMatch) {
    score += entry.kind === "Module" ? 300 : 220;
  }
  if (entry.kind === "Module") {
    score += 72;
  }
  if (hasDefinitionIntent(intent) && isDefinitionEntry(entry)) {
    score += 150;
  }
  if (hasUtilityIntent(intent) && hasAnyTerm(entryTerms, ["util", "utils", "utility"])) {
    score += 190;
  }
  if (hasMappingIntent(intent) && hasAnyTerm(entryTerms, ["map", "mapper", "mapping", "dto", "fhir"])) {
    score += hasAnyTerm(entryTerms, ["fhir", "map", "mapper"]) ? 170 : 80;
  }
  if (hasParameterIntent(intent) && hasAnyTerm(entryTerms, ["param", "params", "parameter", "parameters", "dto", "query"])) {
    score += 180;
  }
  if (category === "feature" && entry.kind === "Service" && hasAnyTerm(entryTerms, ["query"]) && queryTerms.includes("query")) {
    score += 55;
  }

  const missingPenalty = queryCoverage.missing.filter((term) => !LOCATION_DOMAIN_NOISE_TERMS.has(term)).length * 18;
  return Math.min(520, Math.max(0, score - missingPenalty));
}

function hasFileLocationIntent(intent: NormalizedIntent): boolean {
  return /\b(where|defined|definition|implemented|implementation|mapping|mappings|utilities|utility|utils?|params?|parameters?)\b/i.test(intent.raw) ||
    intent.tokens.some((term) => LOCATION_QUERY_TERMS.has(singularize(term)));
}

function hasDefinitionIntent(intent: NormalizedIntent): boolean {
  const terms = new Set(intent.tokens.map(singularize));
  return /\b(defined|definition|types?|keys?)\b/i.test(intent.raw) ||
    terms.has("defined") ||
    terms.has("definition") ||
    terms.has("type") ||
    terms.has("key");
}

function hasUtilityIntent(intent: NormalizedIntent): boolean {
  const terms = new Set(intent.tokens.map(singularize));
  return /\b(utilities|utility|utils?)\b/i.test(intent.raw) ||
    terms.has("utility") ||
    terms.has("util");
}

function hasMappingIntent(intent: NormalizedIntent): boolean {
  const terms = new Set(intent.tokens.map(singularize));
  return /\b(mapping|mappings|mapper|mappers)\b/i.test(intent.raw) ||
    terms.has("mapping") ||
    terms.has("mapper");
}

function hasParameterIntent(intent: NormalizedIntent): boolean {
  const terms = new Set(intent.tokens.map(singularize));
  return /\b(params?|parameters?)\b/i.test(intent.raw) ||
    terms.has("param") ||
    terms.has("parameter");
}

function isDefinitionEntry(entry: SemanticIndexEntry): boolean {
  return DEFINITION_KINDS.has(entry.kind) ||
    hasAnyTerm(fileLocationTerms(entry), ["type", "types", "const", "constants", "enum", "schema"]);
}

function fileLocationTerms(entry: SemanticIndexEntry): ReadonlySet<string> {
  return new Set(tokenize([
    entry.stableId,
    entry.displayName,
    entry.normalizedName,
    entry.filePath ?? "",
    entry.folderPath ?? "",
  ].join(" ")).map(singularize));
}

function fileStemMatchesIntent(entry: SemanticIndexEntry, intent: NormalizedIntent): boolean {
  const stem = fileStem(entry);
  if (!stem) {
    return false;
  }
  const stemTerms = tokenize(stem).map(singularize).filter((term) => term.length > 1 && !["src", "ts"].includes(term));
  if (stemTerms.length === 0) {
    return false;
  }
  const queryTerms = new Set(intent.tokens.map(singularize).flatMap((term) => relatedLocationTerms(term)));
  const matchedTerms = stemTerms.filter((term) => queryTerms.has(term));
  if (matchedTerms.length === stemTerms.length) {
    return true;
  }

  const stemCompact = compactTokenString(stem);
  const queryCompact = compactTokenString(intent.raw);
  return stemCompact.length >= 6 && queryCompact.includes(stemCompact);
}

function fileStem(entry: SemanticIndexEntry): string {
  const source = entry.filePath || entry.displayName;
  const last = source.split("/").pop() ?? source;
  return last.replace(/\.[^.]+$/, "");
}

function compactTokenString(value: string): string {
  return tokenize(value).map(singularize).join("");
}

function relatedLocationTerms(term: string): readonly string[] {
  switch (singularize(term)) {
    case "mapping":
    case "mapper":
      return ["map", "mapper", "mapping"];
    case "utilities":
    case "utility":
    case "util":
    case "utils":
      return ["util", "utils", "utility"];
    case "params":
    case "param":
    case "parameter":
    case "parameters":
      return ["param", "params", "parameter", "parameters"];
    case "types":
    case "type":
      return ["type", "types"];
    case "keys":
    case "key":
      return ["key", "keys"];
    default:
      return [singularize(term)];
  }
}

function hasAnyTerm(terms: ReadonlySet<string>, values: readonly string[]): boolean {
  return values.some((value) => terms.has(value));
}

function repositoryLocalityConfidence(entry: SemanticIndexEntry): number {
  if (!isRepositoryLocalEntry(entry)) {
    return 0.08;
  }
  if (isGenericUtilityEntry(entry)) {
    return 0.72;
  }
  if (!entry.filePath && (entry.kind === "Dependency" || entry.kind === "Framework")) {
    return 0.2;
  }
  return 1;
}

function architectureAgreementConfidence(entry: SemanticIndexEntry, category: SearchCategory): number {
  if (isExternalOrFrameworkEntry(entry)) {
    return 0.12;
  }
  if (isPreferredRepositorySeedEntry(entry)) {
    return 1;
  }
  if (categoryTypeSet(category)?.has(entry.kind)) {
    return 0.82;
  }
  if (entry.architectureLayer === "architecture" && category === "feature") {
    return 0.4;
  }
  return entry.architectureLayer === "language" ? 0.55 : 0.65;
}

function graphConnectivityConfidence(entry: SemanticIndexEntry): number {
  return Math.min(1, 0.25 + Math.log2(entry.relationships.degree + 1) / 4);
}

function repositoryLocalityBoost(entry: SemanticIndexEntry): number {
  let score = 0;
  if (isRepositoryLocalEntry(entry)) {
    score += 56;
    score += REPOSITORY_LOCAL_KIND_BOOSTS[entry.kind] ?? 0;
  }
  if (isDtoLikeEntry(entry)) {
    score += 46;
  }
  if (isMapperEntry(entry)) {
    score += 34;
  }
  if (isFeatureModuleEntry(entry)) {
    score += 22;
  }
  return score;
}

function repositoryRankingPenalty(entry: SemanticIndexEntry): number {
  let penalty = 0;
  const text = `${entry.stableId} ${entry.filePath ?? ""} ${entry.package ?? ""} ${entry.displayName}`.toLowerCase();
  if (text.includes("node_modules") || entry.stableId.startsWith("dep:")) {
    penalty += 260;
  }
  if (/(\bdto\b|dto$|schema$|type$|types$|generated|__generated__)/i.test(entry.displayName) && !isRepositoryLocalEntry(entry)) {
    penalty += 90;
  }
  if (/node_modules|@nestjs\/|@medplum\/|next\/dist|react\/|typescript\/lib|@types\//i.test(text)) {
    penalty += 180;
  }
  if (isExternalOrFrameworkEntry(entry)) {
    penalty += 120;
  }
  if (/^framework:|framework|adapter|platform|runtime/.test(entry.stableId.toLowerCase()) && !isRepositoryLocalEntry(entry)) {
    penalty += 90;
  }
  if (isGenericUtilityEntry(entry)) {
    penalty += 55;
  }
  return penalty;
}

function repositoryLocalityEvidence(entry: SemanticIndexEntry): string {
  return isRepositoryLocalEntry(entry)
    ? `${entry.kind} from repository-local graph evidence`
    : `${entry.kind} from external or generated boundary`;
}

function repositoryNoiseEvidence(entry: SemanticIndexEntry, missingTerms: readonly string[] = []): string {
  const missing = missingTerms.length > 0 ? `; missing query term(s): ${missingTerms.join(", ")}` : "";
  return `${entry.displayName} is external, generated, generic framework-adjacent, or lower-coverage evidence${missing}`;
}

function isRepositoryLocalEntry(entry: SemanticIndexEntry): boolean {
  const text = `${entry.stableId} ${entry.filePath ?? ""} ${entry.package ?? ""}`.toLowerCase();
  return !text.includes("node_modules") &&
    !entry.stableId.startsWith("dep:") &&
    !entry.stableId.startsWith("framework:") &&
    !isKnownExternalPackageEntry(entry);
}

function isRepositorySymbolEntry(entry: SemanticIndexEntry): boolean {
  return ["Function", "Method", "Class", "Interface", "TypeAlias", "Enum", "Field", "Model", "Resource"].includes(entry.kind);
}

function isDtoLikeEntry(entry: SemanticIndexEntry): boolean {
  const text = `${entry.displayName} ${entry.filePath ?? ""} ${entry.keywords.join(" ")}`;
  return ["Model", "Interface", "TypeAlias", "Class"].includes(entry.kind) && /\bdto\b|dto$|data transfer|payload|request|response/i.test(text);
}

function featureOwnerBoostFor(entry: SemanticIndexEntry, category: SearchCategory): number {
  if ((category !== "feature" && category !== "concept") || !isRepositoryLocalEntry(entry)) {
    return 0;
  }
  if (entry.kind === "Service" || entry.kind === "Provider") {
    return 170;
  }
  if (entry.kind === "Class" && /service$/i.test(entry.displayName)) {
    return 170;
  }
  if (entry.kind === "Controller") {
    return 90;
  }
  return 0;
}

function isFeatureModuleEntry(entry: SemanticIndexEntry): boolean {
  return entry.kind === "Module" && isRepositoryLocalEntry(entry) && !isGenericUtilityEntry(entry);
}

function isPreferredRepositorySeedEntry(entry: SemanticIndexEntry): boolean {
  return isRepositoryLocalEntry(entry) && (
    ["Service", "Controller", "Repository", "Method", "Route", "Operation", "Configuration", "EnvironmentVariable", "Guard", "Permission", "Middleware"].includes(entry.kind) ||
    isDtoLikeEntry(entry) ||
    isFeatureModuleEntry(entry) ||
    isMapperEntry(entry)
  );
}

function isMapperEntry(entry: SemanticIndexEntry): boolean {
  return isRepositoryLocalEntry(entry) && /\bmapper\b|mapper$/i.test(`${entry.displayName} ${entry.filePath ?? ""}`);
}

function isExternalOrFrameworkEntry(entry: SemanticIndexEntry): boolean {
  return !isRepositoryLocalEntry(entry) ||
    entry.kind === "Dependency" ||
    entry.kind === "Framework" ||
    isKnownExternalPackageEntry(entry);
}

function isKnownExternalPackageEntry(entry: SemanticIndexEntry): boolean {
  const text = `${entry.stableId} ${entry.displayName} ${entry.package ?? ""} ${entry.filePath ?? ""}`.toLowerCase();
  return FRAMEWORK_PACKAGE_PATTERN.test(text) ||
    /(^|[/:])(@nestjs|@medplum|@types|@angular|next|react|typescript|express|fastify)([/:-]|$)/.test(text) ||
    /(^|[/:])(node|npm):/.test(text);
}

function isGenericUtilityEntry(entry: SemanticIndexEntry): boolean {
  const text = `${entry.stableId} ${entry.displayName} ${entry.filePath ?? ""}`.toLowerCase();
  return /(^|[/.:-])(common|shared|utils?|helpers?|internal|misc|core|index)([/.:-]|$)/.test(text) ||
    /\b(base|abstract|generic|utility|utils?|helpers?)\b/.test(entry.displayName);
}

function fuzzyEntryMatch(entry: SemanticIndexEntry, intent: NormalizedIntent): boolean {
  const isMatch = (text: string): boolean => {
    const lowerCaseText = text.toLowerCase();
    return intent.tokens.some((token) => lowerCaseText.includes(token));
  };
  return isMatch(entry.stableId) || isMatch(entry.displayName) || entry.aliases.some(isMatch) || entry.keywords.some(isMatch);
}

function recommendCapability(
  intent: NormalizedIntent,
  candidates: readonly SemanticCandidate[],
  category: SearchCategory,
): string {
  if (category === "configuration") {
    return "ConfigurationUsage";
  }
  if (category === "environment") {
    return "EnvironmentUsage";
  }
  if (category === "route") {
    return "RequestTrace";
  }
  const terms = new Set(intent.expandedTerms);
  const matched = RELATIONSHIP_CAPABILITIES
    .map((item) => ({
      capability: item.capability,
      score: item.terms.filter((term) => terms.has(term)).length,
    }))
    .sort((left, right) => right.score - left.score || compareCodeUnits(left.capability, right.capability))[0];
  if (matched && matched.score > 0) {
    return matched.capability;
  }
  const topKind = candidates[0]?.kind;
  if (topKind === "Route" || topKind === "Controller") {
    return "RequestTrace";
  }
  if (topKind === "Configuration" || topKind === "EnvironmentVariable") {
    return "ConfigurationUsage";
  }
  return category === "repository" ? "ArchitectureSummary" : "FeatureTouchpoints";
}

// Set while an index is built or a query is ranked. tokenize() is pure, and both call it many times per string:
// a build millions of times on far fewer strings, and ranking several times on each candidate's text.
let tokenCache: Map<string, readonly string[]> | undefined;
let noisyAliasCache: Map<string, boolean> | undefined;
let featureTextCache: Map<SemanticIndexEntry, FeatureText> | undefined;

function withTokenCache<T>(run: () => T): T {
  if (tokenCache) {
    return run();
  }
  tokenCache = new Map();
  noisyAliasCache = new Map();
  featureTextCache = new Map();
  try {
    return run();
  } finally {
    tokenCache = undefined;
    noisyAliasCache = undefined;
    featureTextCache = undefined;
  }
}

interface FeatureText {
  readonly lowerText: string;
  readonly tokens: ReadonlySet<string>;
  readonly tokenStems: ReadonlySet<string>;
}

// An entry's id, name, paths, parents, neighbors and docs as one text. Four ranking functions each joined and
// tokenized it again, several times per candidate; a query now does that once per entry.
function featureTextOf(entry: SemanticIndexEntry): FeatureText {
  let featureText = featureTextCache?.get(entry);
  if (!featureText) {
    const text = [
      entry.stableId,
      entry.displayName,
      entry.filePath ?? "",
      entry.folderPath ?? "",
      entry.parentChain.join(" "),
      entry.relationships.neighborNames.join(" "),
      entry.documentation ?? "",
      entry.comments ?? "",
    ].join(" ");
    const tokens = tokenize(text);
    featureText = { lowerText: text.toLowerCase(), tokens: new Set(tokens), tokenStems: new Set(tokens.map(singularize)) };
    featureTextCache?.set(entry, featureText);
  }
  return featureText;
}

function tokenize(value: string): readonly string[] {
  let tokens = tokenCache?.get(value);
  if (!tokens) {
    tokens = uniqueStrings(splitIdentifier(value)
      .map((part) => normalizeToken(part))
      .filter((part) => part.length > 0)
      .filter((part) => !STOP_WORDS.has(part))
      .flatMap((part) => uniqueStrings([part, singularize(part)])));
    tokenCache?.set(value, tokens);
  }
  return tokens;
}

function splitIdentifier(value: string): readonly string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[@#]/g, " ")
    .replace(/[:./\\|()[\]{}<>,;'"`~!$%^&*+=?]+/g, " ")
    .replace(/[-_]+/g, " ")
    .split(/\s+/g)
    .filter(Boolean);
}

function normalizeToken(token: string): string {
  return token
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function normalizePhrase(value: string): string {
  return tokenize(value).join(" ");
}

function phraseVariants(raw: string, tokens: readonly string[]): readonly string[] {
  const variants = new Set<string>();
  const normalized = normalizePhrase(raw);
  if (normalized) {
    variants.add(normalized);
  }
  if (tokens.length > 0) {
    variants.add(tokens.join(" "));
    variants.add(tokens.join(""));
    variants.add(tokens.join("-"));
    variants.add(tokens.join("_"));
  }
  const withoutSuffix = stripFrameworkSuffix(tokens);
  if (withoutSuffix.length > 0) {
    variants.add(withoutSuffix.join(" "));
    variants.add(withoutSuffix.join(""));
  }
  return uniqueStrings([...variants]);
}

function stripFrameworkSuffix(tokens: readonly string[]): readonly string[] {
  let stripped = [...tokens];
  while (stripped.length > 1 && FRAMEWORK_SUFFIXES.has(stripped[stripped.length - 1] ?? "")) {
    stripped = stripped.slice(0, -1);
  }
  return stripped;
}

function singularize(value: string): string {
  if (value.endsWith("ies") && value.length > 4) {
    return `${value.slice(0, -3)}y`;
  }
  if (value.endsWith("sses")) {
    return value.slice(0, -2);
  }
  if (value.endsWith("s") && !value.endsWith("ss") && value.length > 3) {
    return value.slice(0, -1);
  }
  return value;
}

function pluralize(value: string): string {
  if (value.endsWith("y") && value.length > 2) {
    return `${value.slice(0, -1)}ies`;
  }
  if (value.endsWith("s")) {
    return value;
  }
  return `${value}s`;
}

function aliasesForNodeType(type: NodeType): readonly string[] {
  switch (type) {
    case "Route":
    case "Operation":
      return ["api", "endpoint", "route", "request"];
    case "Controller":
      return ["controller", "handler", "route"];
    case "Service":
    case "Provider":
      return ["service", "provider", "injectable"];
    case "Repository":
      return ["repository", "repo", "persistence", "database"];
    case "Model":
      return ["model", "dto", "schema", "contract", "payload"];
    case "Resource":
      return ["resource", "model"];
    case "Configuration":
      return ["config", "configuration", "setting"];
    case "EnvironmentVariable":
      return ["env", "environment", "secret", "variable"];
    case "Framework":
      return ["framework", "library"];
    case "Package":
      return ["package", "workspace"];
    default:
      return [type.toLowerCase()];
  }
}

function isDtoLikeNode(node: SoftwareGraphNode): boolean {
  const text = `${node.name} ${node.file ?? ""}`;
  return ["Model", "Interface", "TypeAlias", "Class"].includes(node.type) && /\bdto\b|dto$|data transfer|payload|request|response/i.test(text);
}

function isFeatureModuleNode(node: SoftwareGraphNode): boolean {
  return node.type === "Module" && !/(^|[/.:-])(common|shared|utils?|helpers?|internal|misc|core|index)([/.:-]|$)/i.test(`${node.id} ${node.name} ${node.file ?? ""}`);
}

function expansionsFor(token: string): readonly string[] {
  return Object.prototype.hasOwnProperty.call(SEMANTIC_EXPANSIONS, token)
    ? SEMANTIC_EXPANSIONS[token] ?? []
    : [];
}

function categoryTypeSet(category: SearchCategory): ReadonlySet<NodeType> | undefined {
  const types = CATEGORY_TYPES[category];
  return types.length > 0 ? new Set(types) : undefined;
}

function includeEntryForCategory(
  entry: SemanticIndexEntry,
  intent: NormalizedIntent,
  category: SearchCategory,
): boolean {
  if (category !== "concept") {
    return true;
  }
  if (!["Import", "Export", "Decorator"].includes(entry.kind)) {
    return true;
  }
  const kind = entry.kind.toLowerCase();
  return intent.tokens.includes(kind) || intent.raw === entry.stableId || intent.normalized === entry.normalizedName;
}

function categoryBoostFor(entry: SemanticIndexEntry, category: SearchCategory): number {
  if (category === "concept") {
    return ["Service", "Provider", "Controller", "Route", "Operation", "Repository", "Model", "Resource", "Function", "Method", "Class", "Interface", "TypeAlias", "Module", "Configuration", "EnvironmentVariable"].includes(entry.kind)
      ? 45
      : 0;
  }
  const types = CATEGORY_TYPES[category];
  if (types.length === 0) {
    return 0;
  }
  const base = types.includes(entry.kind) ? 75 : 0;
  if (category === "feature" && isFeatureModuleEntry(entry)) {
    return base + 10;
  }
  if (category === "feature" && isDtoLikeEntry(entry)) {
    return base + 20;
  }
  return base;
}

function nodeImportance(node: SoftwareGraphNode, degree: number, inbound: number): number {
  const layerWeight = {
    Workspace: 5,
    Application: 5,
    Package: 4,
    Module: 4,
    Controller: 4,
    Route: 4,
    Service: 4,
    Provider: 3,
    Repository: 3,
    Configuration: 3,
    EnvironmentVariable: 3,
  } as Partial<Record<NodeType, number>>;
  return round((layerWeight[node.type] ?? 1) + Math.log2(degree + 1) + Math.log2(inbound + 1), 3);
}

function architectureLayer(node: SoftwareGraphNode): string {
  if (["Route", "Controller", "Operation", "Middleware", "Guard"].includes(node.type)) {
    return "application-boundary";
  }
  if (["Service", "Provider", "Factory"].includes(node.type)) {
    return "application-service";
  }
  if (["Repository", "DatabaseTable", "Model", "Resource"].includes(node.type)) {
    return "persistence";
  }
  if (["Configuration", "EnvironmentVariable", "BuildTarget", "Script", "Task"].includes(node.type)) {
    return "configuration";
  }
  if (["Package", "Workspace", "Application", "Framework", "Dependency"].includes(node.type)) {
    return "architecture";
  }
  return "language";
}

function parentChainFor(
  node: SoftwareGraphNode,
  nodeById: ReadonlyMap<string, SoftwareGraphNode>,
  incomingEdges: readonly SoftwareGraphEdge[],
): readonly string[] {
  const parents: string[] = [];
  let current = node;
  const seen = new Set<string>([node.id]);
  for (let depth = 0; depth < 8; depth += 1) {
    const parentEdge = incomingEdges.find((edge) =>
      edge.to === current.id && (edge.type === "CONTAINS" || edge.type === "BELONGS_TO" || edge.type === "DECLARES" || edge.type === "REGISTERS")
    );
    if (!parentEdge || seen.has(parentEdge.from)) {
      break;
    }
    const parent = nodeById.get(parentEdge.from);
    if (!parent) {
      break;
    }
    parents.push(`${parent.type}:${parent.name}`);
    seen.add(parent.id);
    current = parent;
  }
  return parents;
}

function containingName(parentChain: readonly string[], type: NodeType): string | undefined {
  const prefix = `${type}:`;
  return parentChain.find((item) => item.startsWith(prefix))?.slice(prefix.length);
}

function metadataTextValues(metadata: JsonObject | undefined): readonly string[] {
  if (!metadata) {
    return [];
  }
  const values: string[] = [];
  collectMetadataText(metadata, values, 0, new WeakSet<object>());
  return values;
}

// Reads metadata as JSON would keep it, so the graph a build just compiled and the same graph read back from disk
// give the same index. Before, a key with an undefined value, such as a tsconfig without `extends`, was indexed
// only in cold builds.
function collectMetadataText(value: unknown, values: string[], depth: number, seen: WeakSet<object>): void {
  if (
    depth > SEMANTIC_METADATA_DEPTH_LIMIT ||
    values.length >= SEMANTIC_METADATA_VALUES_LIMIT ||
    value === null ||
    value === undefined ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    return;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    values.push(truncateSemanticText(String(value)));
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const item of value.slice(0, SEMANTIC_METADATA_ARRAY_LIMIT)) {
      collectMetadataText(item, values, depth + 1, seen);
      if (values.length >= SEMANTIC_METADATA_VALUES_LIMIT) {
        break;
      }
    }
    return;
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined && typeof entry !== "function" && typeof entry !== "symbol")
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .slice(0, SEMANTIC_METADATA_ENTRY_LIMIT)) {
      if (isNoisyMetadataKey(key)) {
        continue;
      }
      values.push(truncateSemanticText(key));
      collectMetadataText(entry, values, depth + 1, seen);
      if (values.length >= SEMANTIC_METADATA_VALUES_LIMIT) {
        break;
      }
    }
  }
}

function isNoisyMetadataKey(key: string): boolean {
  return [
    "abstract",
    "async",
    CALL_SITES_METADATA_KEY,
    "declarationKind",
    "language",
    "parameters",
    "parser",
    "parserVersion",
    "passId",
    "provenance",
    ROUTE_DECLARATIONS_METADATA_KEY,
    "source",
    "static",
    "typeParameters",
  ].includes(key);
}

function routeTextValues(node: SoftwareGraphNode): readonly string[] {
  if (node.type !== "Route" && node.type !== "Operation") {
    return [];
  }
  return [
    stringMetadata(node.metadata, "method") ?? "",
    stringMetadata(node.metadata, "path") ?? "",
    stringMetadata(node.metadata, "route") ?? "",
    node.name,
  ].filter(Boolean);
}

function deterministicDocumentation(metadata: JsonObject | undefined): string | undefined {
  return firstTruncatedMetadata(metadata, ["documentation", "description", "summary"]);
}

function deterministicComments(metadata: JsonObject | undefined): string | undefined {
  return firstTruncatedMetadata(metadata, ["comments", "comment", "jsdoc"]);
}

function stringMetadata(metadata: JsonObject | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function firstTruncatedMetadata(metadata: JsonObject | undefined, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = stringMetadata(metadata, key);
    if (value) {
      return truncateSemanticText(value);
    }
  }
  return undefined;
}

function truncateSemanticText(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > SEMANTIC_TEXT_LIMIT
    ? `${normalized.slice(0, SEMANTIC_TEXT_LIMIT)}...[truncated]`
    : normalized;
}

function frameworkFromNeighbors(neighbors: readonly SoftwareGraphNode[]): string | undefined {
  return neighbors.find((node) => node.type === "Framework")?.name;
}

function folderPath(file: string): string {
  const normalized = normalizePath(file);
  const parts = normalized.split("/");
  parts.pop();
  return parts.join("/") || ".";
}

function countEdgesByType(edges: readonly SoftwareGraphEdge[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const edge of edges) {
    counts.set(edge.type, (counts.get(edge.type) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => compareCodeUnits(left, right)));
}

function groupEdges(edges: readonly SoftwareGraphEdge[], side: "from" | "to"): ReadonlyMap<string, readonly SoftwareGraphEdge[]> {
  const grouped = new Map<string, SoftwareGraphEdge[]>();
  for (const edge of edges) {
    const current = grouped.get(edge[side]) ?? [];
    current.push(edge);
    grouped.set(edge[side], current);
  }
  return new Map([...grouped.entries()].map(([key, values]) => [key, values.sort(compareEdges)] as const));
}

function addInverted(map: Map<string, Set<string>>, term: string, id: string): void {
  if (!term || STOP_WORDS.has(term) || isSemanticNoiseTerm(term) || isNoisySemanticAlias(term)) {
    return;
  }
  const current = map.get(term) ?? new Set<string>();
  if (current.size >= SEMANTIC_INVERTED_IDS_LIMIT) {
    return;
  }
  current.add(id);
  map.set(term, current);
}

function addScore(reasons: ScoreReason[], factor: string, score: number, evidence: string): void {
  if (score <= 0) {
    return;
  }
  reasons.push({ factor, score: round(score, 3), evidence });
}

function compareCandidates(left: SemanticCandidate, right: SemanticCandidate): number {
  return right.score - left.score || compareCodeUnits(left.kind, right.kind) || compareCodeUnits(left.stableId, right.stableId);
}

function compareReasons(left: ScoreReason, right: ScoreReason): number {
  return right.score - left.score || compareCodeUnits(left.factor, right.factor);
}

function compareEntries(left: SemanticIndexEntry, right: SemanticIndexEntry): number {
  return compareCodeUnits(left.stableId, right.stableId);
}

function compareEdges(left: SoftwareGraphEdge, right: SoftwareGraphEdge): number {
  return compareCodeUnits(left.id, right.id);
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(compareCodeUnits);
}

function isSemanticNoiseTerm(term: string): boolean {
  return SEMANTIC_NOISE_TERMS.has(term) || /^\d+[a-z]*$/i.test(term);
}

function isNoisySemanticAlias(alias: string): boolean {
  let noisy = noisyAliasCache?.get(alias);
  if (noisy === undefined) {
    const tokens = tokenize(alias);
    noisy = tokens.length === 0 || tokens.length > 14 || tokens.every(isSemanticNoiseTerm);
    noisyAliasCache?.set(alias, noisy);
  }
  return noisy;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function performanceNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function isNode(value: SoftwareGraphNode | undefined): value is SoftwareGraphNode {
  return Boolean(value);
}

function isEntry(value: SemanticIndexEntry | undefined): value is SemanticIndexEntry {
  return Boolean(value);
}

function withOptionalProperties<T extends object, O extends object>(target: T, optional: O): T & O {
  return {
    ...target,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  } as T & O;
}
