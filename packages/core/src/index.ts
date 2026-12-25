export const SOFTWARE_GRAPH_VERSION = "2.0.0";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = {
  readonly [key: string]: JsonValue | undefined;
};

export const NODE_TYPES = [
  "Workspace",
  "Application",
  "Function",
  "Method",
  "Class",
  "Interface",
  "TypeAlias",
  "Enum",
  "Namespace",
  "Module",
  "Package",
  "Script",
  "Dependency",
  "Task",
  "Pipeline",
  "BuildTarget",
  "Configuration",
  "Container",
  "Workflow",
  "Job",
  "Step",
  "Framework",
  "Decorator",
  "Import",
  "Export",
  "Route",
  "Resource",
  "Operation",
  "Model",
  "Field",
  "Middleware",
  "Provider",
  "Factory",
  "Service",
  "Repository",
  "DatabaseTable",
  "EnvironmentVariable",
  "Event",
  "Permission",
  "Exception",
  "Controller",
  "Guard",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

export const RELATIONSHIP_TYPES = [
  "CALLS",
  "IMPORTS",
  "EXPORTS",
  "USES",
  "RETURNS",
  "THROWS",
  "READS",
  "WRITES",
  "CREATES",
  "IMPLEMENTS",
  "EXTENDS",
  "DEPENDS_ON",
  "DECORATES",
  "INJECTS",
  "REGISTERED_IN",
  "REGISTERS",
  "DECLARES",
  "MOUNTS",
  "PROVIDES",
  "CONSUMES",
  "CONFIGURES",
  "EXECUTES",
  "GENERATES",
  "HANDLES",
  "OVERRIDES",
  "AUTHORIZES",
  "GUARDS",
  "BELONGS_TO",
  "PUBLISHES",
  "SUBSCRIBES",
  "CONTAINS",
  "EXPOSES",
  "REFERENCES",
] as const;

export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

export type DiagnosticSeverity = "info" | "warning" | "error";

export interface SourceSpan {
  readonly file: string;
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface SoftwareGraphRepository {
  readonly root: string;
  readonly name: string;
  readonly packageManager?: string | undefined;
  readonly packageName?: string | undefined;
  /** Repository-specific test locations from `ontoly.config`, on top of the built-in test file names. */
  readonly testPaths?: readonly string[] | undefined;
}

export interface SoftwareGraphNode {
  readonly id: string;
  readonly type: NodeType;
  readonly name: string;
  readonly file?: string | undefined;
  readonly package?: string | undefined;
  readonly span?: SourceSpan | undefined;
  readonly metadata?: JsonObject | undefined;
}

export interface EdgeEvidence {
  readonly kind: "syntax" | "resolver" | "config" | "semantic" | "plugin";
  readonly confidence: "exact" | "inferred" | "low";
  readonly span?: SourceSpan | undefined;
  readonly description?: string | undefined;
}

export interface SoftwareGraphEdge {
  readonly id: string;
  readonly type: RelationshipType;
  readonly from: string;
  readonly to: string;
  readonly evidence?: readonly EdgeEvidence[] | undefined;
  readonly metadata?: JsonObject | undefined;
}

export interface SoftwareGraphDiagnostic {
  readonly id: string;
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly nodeId?: string | undefined;
  readonly edgeId?: string | undefined;
  readonly span?: SourceSpan | undefined;
  readonly metadata?: JsonObject | undefined;
}

export interface GraphIndexes {
  readonly nodeIdsByType: Partial<Record<NodeType, readonly string[]>>;
  readonly edgeIdsByType: Partial<Record<RelationshipType, readonly string[]>>;
  readonly inboundEdgeIdsByNodeId: Record<string, readonly string[]>;
  readonly outboundEdgeIdsByNodeId: Record<string, readonly string[]>;
  readonly edgeIdsBySourceAndType: Record<string, readonly string[]>;
}

export interface SoftwareGraphMetadata {
  readonly generatedAt: string;
  readonly deterministicHash: string;
  readonly fileCount: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly parserVersions: Record<string, string>;
  readonly durationMs?: number | undefined;
}

export interface SoftwareGraph {
  readonly version: string;
  readonly repository: SoftwareGraphRepository;
  readonly nodes: readonly SoftwareGraphNode[];
  readonly edges: readonly SoftwareGraphEdge[];
  readonly diagnostics: readonly SoftwareGraphDiagnostic[];
  readonly indexes: GraphIndexes;
  readonly metadata: SoftwareGraphMetadata;
}

export interface CreateNodeIdInput {
  readonly type: NodeType;
  readonly name: string;
  readonly file?: string | undefined;
  readonly signature?: string | undefined;
}

export interface OntolyPluginContext {
  readonly graph: SoftwareGraph;
}

export interface OntolyPluginResult {
  readonly artifacts?: readonly PluginArtifact[] | undefined;
  readonly diagnostics?: readonly SoftwareGraphDiagnostic[] | undefined;
}

export interface PluginArtifact {
  readonly path: string;
  readonly contents: string;
  readonly mediaType: string;
}

export interface OntolyPlugin {
  readonly name: string;
  readonly version: string;
  readonly run: (context: OntolyPluginContext) => Promise<OntolyPluginResult> | OntolyPluginResult;
}

const NODE_TYPE_PREFIX: Record<NodeType, string> = {
  Workspace: "workspace",
  Application: "app",
  Function: "fn",
  Method: "method",
  Class: "class",
  Interface: "iface",
  TypeAlias: "type",
  Enum: "enum",
  Namespace: "ns",
  Module: "mod",
  Package: "pkg",
  Script: "script",
  Dependency: "dep",
  Task: "task",
  Pipeline: "pipeline",
  BuildTarget: "target",
  Configuration: "config",
  Container: "container",
  Workflow: "workflow",
  Job: "job",
  Step: "step",
  Framework: "framework",
  Decorator: "decorator",
  Import: "import",
  Export: "export",
  Route: "route",
  Resource: "resource",
  Operation: "op",
  Model: "model",
  Field: "field",
  Middleware: "middleware",
  Provider: "provider",
  Factory: "factory",
  Service: "service",
  Repository: "repo",
  DatabaseTable: "table",
  EnvironmentVariable: "env",
  Event: "event",
  Permission: "permission",
  Exception: "exception",
  Controller: "controller",
  Guard: "guard",
};

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    let output = "[";
    for (let index = 0; index < value.length; index += 1) {
      // `?? ""` keeps what join() did for items JSON can't represent, such as undefined.
      output += `${index > 0 ? "," : ""}${stableStringify(value[index]) ?? ""}`;
    }
    return `${output}]`;
  }

  const record = value as Record<string, unknown>;
  let output = "{";
  for (const key of sortedKeys(record)) {
    const entryValue = record[key];
    if (entryValue !== undefined) {
      output += `${output.length > 1 ? "," : ""}${JSON.stringify(key)}:${stableStringify(entryValue)}`;
    }
  }
  return `${output}}`;
}

// Objects of one shape share a key order, so each of the first 4,096 shapes is sorted once.
const sortedKeysByShape = new Map<string, readonly string[]>();

function sortedKeys(record: Record<string, unknown>): readonly string[] {
  const keys = Object.keys(record);
  const shape = JSON.stringify(keys);
  let sorted = sortedKeysByShape.get(shape);
  if (!sorted) {
    sorted = keys.sort(compareCodeUnits);
    if (sortedKeysByShape.size < 4096) {
      sortedKeysByShape.set(shape, sorted);
    }
  }
  return sorted;
}

// Orders by UTF-16 code unit, like the default sort; localeCompare depends on the machine's locale.
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

const FNV64_OFFSET_HIGH = 0xcbf29ce4;
const FNV64_OFFSET_LOW = 0x84222325;
const FNV64_PRIME_LOW = 0x1b3;
const HALF_WORD_BITS = 16;
const HALF_WORD_MASK = 0xffff;

// FNV-1a 64 over UTF-16 code units, as two 32-bit halves; update() calls concatenate.
export class StableHasher {
  #high = FNV64_OFFSET_HIGH;
  #low = FNV64_OFFSET_LOW;

  update(input: string): this {
    let high = this.#high;
    let low = this.#low;

    for (let index = 0; index < input.length; index += 1) {
      low ^= input.charCodeAt(index);
      // Multiplies low in 16-bit halves so every product stays an exact integer.
      const bottomProduct = (low & HALF_WORD_MASK) * FNV64_PRIME_LOW;
      const topProduct = (low >>> HALF_WORD_BITS) * FNV64_PRIME_LOW + (bottomProduct >>> HALF_WORD_BITS);
      // The prime is 2^40 + 0x1b3: its 2^40 term adds low, shifted 8 bits, to the high half.
      high = (Math.imul(high, FNV64_PRIME_LOW) + (topProduct >>> HALF_WORD_BITS) + (low << 8)) | 0;
      low = (topProduct << HALF_WORD_BITS) | (bottomProduct & HALF_WORD_MASK);
    }

    this.#high = high;
    this.#low = low;
    return this;
  }

  digest(): string {
    return toHexWord(this.#high) + toHexWord(this.#low);
  }
}

export function stableHash(input: string): string {
  return new StableHasher().update(input).digest();
}

/** Members of objects and arrays this shallow are hashed one at a time; deeper values are small. */
const HASH_STREAM_DEPTH = 2;

/** The same hash as `stableHash(stableStringify(value))`, without holding the whole document as one string. */
export function stableHashValue(value: unknown): string {
  const hasher = new StableHasher();
  updateStableHash(hasher, value, 0);
  return hasher.digest();
}

function updateStableHash(hasher: StableHasher, value: unknown, depth: number): void {
  if (value === null || typeof value !== "object" || depth === HASH_STREAM_DEPTH) {
    hasher.update(stableStringify(value) ?? "");
    return;
  }

  if (Array.isArray(value)) {
    hasher.update("[");
    for (let index = 0; index < value.length; index += 1) {
      hasher.update(index > 0 ? "," : "");
      updateStableHash(hasher, value[index], depth + 1);
    }
    hasher.update("]");
    return;
  }

  const record = value as Record<string, unknown>;
  let separator = "";
  hasher.update("{");
  for (const key of sortedKeys(record)) {
    if (record[key] !== undefined) {
      hasher.update(`${separator}${JSON.stringify(key)}:`);
      updateStableHash(hasher, record[key], depth + 1);
      separator = ",";
    }
  }
  hasher.update("}");
}

function toHexWord(word: number): string {
  return (word >>> 0).toString(16).padStart(8, "0");
}

// The checkout path says where a graph was built, not what it is, so identity hashes leave it out.
export function repositoryIdentity<T extends { readonly root: string }>(repository: T): Omit<T, "root"> {
  const { root: _root, ...identity } = repository;
  return identity;
}

export function createNodeId(input: CreateNodeIdInput): string {
  const prefix = NODE_TYPE_PREFIX[input.type];
  const name = input.name.trim();
  const normalizedFile = input.file ? normalizePath(input.file) : undefined;

  if (normalizedFile) {
    return `${prefix}:${normalizedFile}:${name}`;
  }

  if (input.signature) {
    return `${prefix}:${name}:${stableHash(input.signature)}`;
  }

  return `${prefix}:${name}`;
}

export function createEdgeId(type: RelationshipType, from: string, to: string): string {
  return `edge:${type.toLowerCase()}:${stableHash(`${type}|${from}|${to}`)}`;
}

export function createDiagnosticId(code: string, message: string, location = ""): string {
  return `diag:${code.toLowerCase()}:${stableHash(`${code}|${message}|${location}`)}`;
}

export function createSyntaxEvidence(
  span: SourceSpan,
  description?: string,
  confidence: EdgeEvidence["confidence"] = "exact",
): EdgeEvidence {
  const evidence: EdgeEvidence = {
    kind: "syntax",
    confidence,
    span,
  };

  if (description) {
    return { ...evidence, description };
  }

  return evidence;
}

export function createGraphBuilder(repository: SoftwareGraphRepository): GraphBuilder {
  return new GraphBuilder(repository);
}

export class GraphBuilder {
  readonly #repository: SoftwareGraphRepository;
  readonly #nodes = new Map<string, SoftwareGraphNode>();
  readonly #edges = new Map<string, SoftwareGraphEdge>();
  readonly #diagnostics = new Map<string, SoftwareGraphDiagnostic>();
  #fileCount = 0;
  #parserVersions: Record<string, string> = {};

  constructor(repository: SoftwareGraphRepository) {
    this.#repository = repository;
  }

  setFileCount(fileCount: number): void {
    this.#fileCount = fileCount;
  }

  setParserVersion(name: string, version: string): void {
    this.#parserVersions = {
      ...this.#parserVersions,
      [name]: version,
    };
  }

  addNode(node: SoftwareGraphNode): SoftwareGraphNode {
    const normalizedNode = normalizeNode(node);
    const existing = this.#nodes.get(normalizedNode.id);

    if (!existing) {
      this.#nodes.set(normalizedNode.id, normalizedNode);
      return normalizedNode;
    }

    const merged = mergeNode(existing, normalizedNode);
    this.#nodes.set(merged.id, merged);
    return merged;
  }

  addEdge(edge: Omit<SoftwareGraphEdge, "id"> & { readonly id?: string | undefined }): SoftwareGraphEdge {
    const normalizedEdge = normalizeEdge({
      ...edge,
      id: edge.id ?? createEdgeId(edge.type, edge.from, edge.to),
    });
    const existing = this.#edges.get(normalizedEdge.id);

    if (!existing) {
      this.#edges.set(normalizedEdge.id, normalizedEdge);
      return normalizedEdge;
    }

    const merged = mergeEdge(existing, normalizedEdge);
    this.#edges.set(merged.id, merged);
    return merged;
  }

  addDiagnostic(diagnostic: SoftwareGraphDiagnostic): SoftwareGraphDiagnostic {
    const existing = this.#diagnostics.get(diagnostic.id);

    if (existing) {
      return existing;
    }

    this.#diagnostics.set(diagnostic.id, diagnostic);
    return diagnostic;
  }

  toGraph(durationMs?: number): SoftwareGraph {
    return createSoftwareGraph({
      repository: this.#repository,
      nodes: [...this.#nodes.values()],
      edges: [...this.#edges.values()],
      diagnostics: [...this.#diagnostics.values()],
      fileCount: this.#fileCount,
      parserVersions: this.#parserVersions,
      durationMs,
    });
  }
}

export interface CreateSoftwareGraphInput {
  readonly repository: SoftwareGraphRepository;
  readonly nodes: readonly SoftwareGraphNode[];
  readonly edges: readonly SoftwareGraphEdge[];
  readonly diagnostics?: readonly SoftwareGraphDiagnostic[] | undefined;
  readonly fileCount?: number | undefined;
  readonly parserVersions?: Record<string, string> | undefined;
  readonly durationMs?: number | undefined;
}

export function createSoftwareGraph(input: CreateSoftwareGraphInput): SoftwareGraph {
  const nodes = [...input.nodes].map(normalizeNode).sort(compareNodes);
  const edges = [...input.edges].map(normalizeEdge).sort(compareEdges);
  const diagnostics = [...(input.diagnostics ?? [])].sort(compareDiagnostics);
  const indexes = buildIndexes(nodes, edges);
  const deterministicHash = stableHashValue({
    repository: repositoryIdentity(input.repository),
    nodes,
    edges,
    diagnostics,
    version: SOFTWARE_GRAPH_VERSION,
  });

  const metadata: SoftwareGraphMetadata = {
    generatedAt: "1970-01-01T00:00:00.000Z",
    deterministicHash,
    fileCount: input.fileCount ?? 0,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    parserVersions: input.parserVersions ?? {},
  };

  const metadataWithDuration =
    input.durationMs === undefined ? metadata : { ...metadata, durationMs: input.durationMs };

  return {
    version: SOFTWARE_GRAPH_VERSION,
    repository: input.repository,
    nodes,
    edges,
    diagnostics,
    indexes,
    metadata: metadataWithDuration,
  };
}

export function buildIndexes(
  nodes: readonly SoftwareGraphNode[],
  edges: readonly SoftwareGraphEdge[],
): GraphIndexes {
  const nodeIdsByType: Partial<Record<NodeType, string[]>> = {};
  const edgeIdsByType: Partial<Record<RelationshipType, string[]>> = {};
  const inboundEdgeIdsByNodeId: Record<string, string[]> = {};
  const outboundEdgeIdsByNodeId: Record<string, string[]> = {};
  const edgeIdsBySourceAndType: Record<string, string[]> = {};

  for (const node of nodes) {
    pushIndexValue(nodeIdsByType, node.type, node.id);
  }

  for (const edge of edges) {
    pushIndexValue(edgeIdsByType, edge.type, edge.id);
    pushRecordValue(outboundEdgeIdsByNodeId, edge.from, edge.id);
    pushRecordValue(inboundEdgeIdsByNodeId, edge.to, edge.id);
    pushRecordValue(edgeIdsBySourceAndType, `${edge.from}:${edge.type}`, edge.id);
  }

  return {
    nodeIdsByType: sortIndex(nodeIdsByType),
    edgeIdsByType: sortIndex(edgeIdsByType),
    inboundEdgeIdsByNodeId: sortRecord(inboundEdgeIdsByNodeId),
    outboundEdgeIdsByNodeId: sortRecord(outboundEdgeIdsByNodeId),
    edgeIdsBySourceAndType: sortRecord(edgeIdsBySourceAndType),
  };
}

export function summarizeGraph(graph: SoftwareGraph): string {
  const nodeSummary = summarizeCounts(graph.nodes.map((node) => node.type));
  const edgeSummary = summarizeCounts(graph.edges.map((edge) => edge.type));

  return [
    `Repository: ${graph.repository.name}`,
    `Files: ${graph.metadata.fileCount}`,
    `Nodes: ${graph.nodes.length}${nodeSummary ? ` (${nodeSummary})` : ""}`,
    `Edges: ${graph.edges.length}${edgeSummary ? ` (${edgeSummary})` : ""}`,
    `Diagnostics: ${graph.diagnostics.length}`,
    `Hash: ${graph.metadata.deterministicHash}`,
  ].join("\n");
}

export function getNode(graph: SoftwareGraph, id: string): SoftwareGraphNode | undefined {
  return graph.nodes.find((node) => node.id === id);
}

export function getEdge(graph: SoftwareGraph, id: string): SoftwareGraphEdge | undefined {
  return graph.edges.find((edge) => edge.id === id);
}

export * from "./call-sites";
export * from "./route-declarations";
export * from "./semantic-index";
export * from "./test-files";

function normalizeNode(node: SoftwareGraphNode): SoftwareGraphNode {
  const normalized: SoftwareGraphNode = {
    id: node.id,
    type: node.type,
    name: node.name,
  };

  return withOptionalProperties(normalized, {
    file: node.file ? normalizePath(node.file) : undefined,
    package: node.package,
    span: node.span ? normalizeSpan(node.span) : undefined,
    metadata: node.metadata,
  });
}

function normalizeEdge(edge: SoftwareGraphEdge): SoftwareGraphEdge {
  const normalized: SoftwareGraphEdge = {
    id: edge.id,
    type: edge.type,
    from: edge.from,
    to: edge.to,
  };

  return withOptionalProperties(normalized, {
    evidence: edge.evidence?.map((item) => ({
      ...item,
      span: item.span ? normalizeSpan(item.span) : undefined,
    })),
    metadata: edge.metadata,
  });
}

function normalizeSpan(span: SourceSpan): SourceSpan {
  return {
    ...span,
    file: normalizePath(span.file),
  };
}

function mergeNode(left: SoftwareGraphNode, right: SoftwareGraphNode): SoftwareGraphNode {
  const merged: SoftwareGraphNode = {
    ...left,
    metadata: mergeJsonObject(left.metadata, right.metadata),
  };

  return withOptionalProperties(merged, {
    span: left.span ?? right.span,
    file: left.file ?? right.file,
    package: left.package ?? right.package,
  });
}

function mergeEdge(left: SoftwareGraphEdge, right: SoftwareGraphEdge): SoftwareGraphEdge {
  const evidence = dedupeEvidence([...(left.evidence ?? []), ...(right.evidence ?? [])]);
  const merged: SoftwareGraphEdge = {
    ...left,
    metadata: mergeJsonObject(left.metadata, right.metadata),
  };

  return withOptionalProperties(merged, {
    evidence: evidence.length > 0 ? evidence : undefined,
  });
}

function mergeJsonObject(
  left: JsonObject | undefined,
  right: JsonObject | undefined,
): JsonObject | undefined {
  if (!left && !right) {
    return undefined;
  }

  return {
    ...(left ?? {}),
    ...(right ?? {}),
  };
}

function dedupeEvidence(evidence: readonly EdgeEvidence[]): readonly EdgeEvidence[] {
  const seen = new Set<string>();
  const deduped: EdgeEvidence[] = [];

  for (const item of evidence) {
    const key = stableStringify(item);

    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }

  return deduped.sort((left, right) => compareCodeUnits(stableStringify(left), stableStringify(right)));
}

function pushIndexValue<T extends string>(
  index: Partial<Record<T, string[]>>,
  key: T,
  value: string,
): void {
  const values = index[key] ?? [];
  values.push(value);
  index[key] = values;
}

function pushRecordValue(index: Record<string, string[]>, key: string, value: string): void {
  const values = index[key] ?? [];
  values.push(value);
  index[key] = values;
}

function sortIndex<T extends string>(
  index: Partial<Record<T, string[]>>,
): Partial<Record<T, readonly string[]>> {
  const sortedEntries = Object.entries(index)
    .map(([key, values]) => [key, [...(values as string[])].sort()] as const)
    .sort(([left], [right]) => compareCodeUnits(left, right));

  return Object.fromEntries(sortedEntries) as unknown as Partial<Record<T, readonly string[]>>;
}

function sortRecord(index: Record<string, string[]>): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(index)
      .map(([key, values]) => [key, [...values].sort()] as const)
      .sort(([left], [right]) => compareCodeUnits(left, right)),
  );
}

function summarizeCounts(values: readonly string[]): string {
  const counts = new Map<string, number>();

  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([value, count]) => `${value} ${count}`)
    .join(", ");
}

function compareNodes(left: SoftwareGraphNode, right: SoftwareGraphNode): number {
  return compareCodeUnits(left.id, right.id);
}

function compareEdges(left: SoftwareGraphEdge, right: SoftwareGraphEdge): number {
  return compareCodeUnits(left.id, right.id);
}

function compareDiagnostics(
  left: SoftwareGraphDiagnostic,
  right: SoftwareGraphDiagnostic,
): number {
  return compareCodeUnits(left.id, right.id);
}

function withOptionalProperties<T extends object, O extends object>(target: T, optional: O): T & O {
  const entries = Object.entries(optional).filter(([, value]) => value !== undefined);
  return {
    ...target,
    ...Object.fromEntries(entries),
  } as T & O;
}
