import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  analyzeSemanticCoverage,
  createSemanticEntityReport,
  formatCoverageHuman,
  formatCoverageMarkdown,
  type SemanticCoverageReport,
  type SemanticEntityReport,
} from "@0xsarwagya/ontoly-analyzers";
import {
  findGraphArtifactDirectory,
  getCompilerProductPath,
  getGraphArtifactPaths,
  loadCurrentSemanticIndex,
  loadGraph,
  loadOrCreateSemanticIndex,
  type GraphArtifactPaths,
} from "@0xsarwagya/ontoly-cache";
import {
  capabilityResultToJson,
  createCapabilityRegistry,
  createCapabilityEngine,
  defaultCapabilities,
  needsSemanticIndex,
  type CapabilityContext,
  type CapabilityEngine,
  type CapabilityName,
  type CapabilityResult,
  type SerializedNode,
} from "@0xsarwagya/ontoly-capabilities";
import {
  buildSoftwareGraph,
  buildSoftwareGraphWithArtifacts,
  checkGraphFreshness,
  describeGraphFreshness,
  doctorRepository,
  initializeOntolyProject,
  watchSoftwareGraph,
  writeGraphArtifacts,
  type CompilerCacheView,
  type CompilerPass,
  type CompilerProgressListener,
  type DoctorCheck,
  type LanguageInventory,
  type LanguageSupport,
  type GraphFreshness,
  type SourceSnapshot,
} from "@0xsarwagya/ontoly-compiler";
import {
  compareCodeUnits,
  createSoftwareGraph,
  stableHash,
  stableStringify,
  summarizeGraph,
  type JsonObject,
  type JsonValue,
  type SoftwareGraph,
  type SoftwareGraphEdge,
  type SoftwareGraphDiagnostic,
  type SoftwareGraphNode,
  type SourceSpan,
} from "@0xsarwagya/ontoly-core";
import { diffSoftwareGraphs, type GraphDiff } from "@0xsarwagya/ontoly-diff";
import {
  ARTIFACT_DESCRIPTORS,
  artifactRequirement,
  createArtifact,
  createDefaultEnhancerContext,
  createMemoryEnhancerCache,
  defineEnhancer,
  discoverEnhancerManifests,
  runEnhancerPipeline,
  validateEnhancers,
  visualizeEnhancerPipeline,
  type Enhancer,
  type EnhancerCache,
  type EnhancerManifest,
  type EnhancerPipelineResult,
  type EnhancerRunResult,
  type EnhancerValidationIssue,
  type OntolyArtifact,
} from "@0xsarwagya/ontoly-enhancer";
import {
  createHistoryArtifact,
  createHistoryEnhancer,
  HistoryIndexingError,
  validateHistoryArtifact,
  type CoChangeRelationship,
  type HistoryArtifact,
  type NodeHistory,
} from "@0xsarwagya/ontoly-enhancer-history";
import {
  createSemanticsEnhancer,
  validateSemanticsArtifact,
  type SemanticsArtifact,
} from "@0xsarwagya/ontoly-enhancer-semantics";
import { createIntelligence } from "@0xsarwagya/ontoly-intelligence";
import {
  createSemanticIndex,
  findConcept,
  findConfiguration as searchConfiguration,
  findEntryPoint,
  findEnvironment,
  findFeature,
  findRepositoryConcept,
  findRoute as searchRoute,
  findSymbol,
  isTestFile,
  type SearchCategory,
  type SemanticCandidate,
  type SemanticIndex,
  type SemanticSearchResult,
} from "@0xsarwagya/ontoly-core";
import {
  answerJsonRpcMessage,
  createMcpRuntime,
  isJsonRpcMessage,
  McpCapabilityError,
  type McpCapabilityName,
  type McpCapabilityRequest,
  type McpRuntime,
  type McpToolOutcome,
  type McpToolServer,
} from "@0xsarwagya/ontoly-mcp";
import { createInteractiveHtmlGraph } from "@0xsarwagya/ontoly-plugin-html";
import {
  createQueryEngine,
  describeCandidates,
  listLikelyCandidates,
  createUnresolvedCallReport,
  type GraphStatistics,
  type GraphTraversal,
  type UnresolvedCallReport,
} from "@0xsarwagya/ontoly-query";
import type { TypeScriptProject } from "@0xsarwagya/ontoly-typescript";
import {
  doctorOntolySkills,
  listOntolySkills,
  userSkillsRoots,
  validateInstalledOntolySkills,
  validateOntolySkills,
  type SkillValidationReport,
} from "./skills";
import { checkInstallDrift } from "./install-drift";
import { findHeapLimit, readBuildThreadTask, runBuildProcess } from "./build-memory";
import { createOntolyOutputBundle, type OntolyOutputBundle } from "./output";

interface ParsedCli {
  readonly command: string;
  readonly positional: readonly string[];
  readonly flags: ReadonlyMap<string, string | boolean>;
}

interface RepositoryLocation {
  readonly root: string;
  readonly outputRoot: string;
  readonly source: RepositorySource;
}

interface PreparedRepository extends RepositoryLocation {
  readonly cleanup: () => Promise<void>;
}

interface PromptEnvironment {
  readonly stdinIsTTY?: boolean | undefined;
  readonly stdoutIsTTY?: boolean | undefined;
}

interface CapabilityProfileReport {
  readonly capability: CapabilityName;
  readonly durationMs: number;
  readonly summary: string;
  readonly confidence: CapabilityResult["confidence"];
  readonly budget: unknown;
  readonly stages: unknown;
  readonly hotspots: readonly string[];
  readonly diagnostics: CapabilityResult["diagnostics"];
}

type RepositorySource =
  | {
    readonly kind: "local";
  }
  | {
    readonly kind: "remote";
    readonly remote: string;
    readonly checkoutRoot: string;
  };

type CliLogLevel = "info" | "success" | "warning" | "error" | "debug" | "trace";

interface CliLogger {
  readonly write: (message?: string) => void;
  readonly info: (message: string) => void;
  readonly success: (message: string) => void;
  readonly warning: (message: string) => void;
  readonly error: (message: string) => void;
  readonly debug: (message: string) => void;
  readonly trace: (message: string) => void;
}

interface CliErrorInput {
  readonly code: string;
  readonly message: string;
  readonly suggestion?: string | undefined;
  readonly docs?: string | undefined;
  readonly cause?: unknown;
  readonly exitCode?: number | undefined;
  /** Extra members of the `error` object that `--json` prints. */
  readonly details?: JsonObject | undefined;
}

class OntolyCliError extends Error {
  readonly code: string;
  readonly suggestion?: string | undefined;
  readonly docs?: string | undefined;
  readonly exitCode: number;
  readonly details: JsonObject;

  constructor(input: CliErrorInput) {
    super(input.message, { cause: input.cause });
    this.name = "OntolyCliError";
    this.code = input.code;
    this.suggestion = input.suggestion;
    this.docs = input.docs;
    this.exitCode = input.exitCode ?? 1;
    this.details = input.details ?? {};
  }
}

// Flags read with flagBoolean never take a value, so `--json auth` keeps `auth` as a positional argument.
const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "bundle", "ci", "debug", "global", "help", "json", "list", "log-json", "no-cache", "no-color", "no-html",
  "no-parallel", "no-prompt", "progress", "strict", "trace", "verbose", "with-graph", "yes",
]);

const parsed = parseCli(process.argv.slice(2));
const logger = createCliLogger(parsed);

const ENHANCER_CACHE_MAX_BYTES = 5_000_000;
const ENHANCER_DISK_CACHE_EXCLUDED_ARTIFACTS = new Set(["SemanticIndex", "Semantics", "SoftwareGraph", "HtmlGraph"]);
const JSON_WRITE_BUFFER_BYTES = 1024 * 1024;
// Major bumps on a breaking change to any --json output; additive changes keep it.
const JSON_OUTPUT_SCHEMA_VERSION = "1.0.0";
// Their --output names where they write, so the graph may be elsewhere.
const ARTIFACT_WRITING_COMMANDS: ReadonlySet<string> = new Set(["coverage", "enhancer", "semantics", "history"]);
const EVIDENCE_PACK_NODE_LIMIT = 20;
const EVIDENCE_PACK_EDGE_LIMIT = 50;
const EVIDENCE_PACK_FILE_LIMIT = 10;
const EVIDENCE_PACK_SEED_LIMIT = 80;
const EVIDENCE_PACK_PER_NODE_EDGE_LIMIT = 8;

if (isCliEntrypoint()) {
  run(parsed).catch((error) => {
    logger.error(formatCliError(error));
    if (isJsonRequested(parsed)) {
      writeJsonOutput({ error: serializeCliError(error) });
    }
    process.exitCode = error instanceof OntolyCliError ? error.exitCode : 1;
  });
}

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) {
    return false;
  }

  return canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));
}

function canonicalPath(file: string): string {
  try {
    return realpathSync(resolve(file));
  } catch {
    return resolve(file);
  }
}

function isJsonRequested(cli: ParsedCli): boolean {
  return flagBoolean(cli, "json") || flagString(cli, "format", "") === "json";
}

function isVersionCommand(cli: ParsedCli): boolean {
  return cli.command === "version" || cli.command === "--version" || cli.command === "-v";
}

async function run(cli: ParsedCli): Promise<void> {
  if (isVersionCommand(cli)) {
    printVersion(cli);
    return;
  }

  if (flagBoolean(cli, "help") && cli.command !== "help") {
    printCommandHelp(cli.command);
    return;
  }

  if (flagBoolean(cli, "debug")) {
    logger.debug("Debug logging enabled.");
  }

  switch (cli.command) {
    case "init":
      await initCommand(cli);
      return;

    case "build":
      await buildCommand(cli);
      return;

    case "output":
    case "compile":
      await outputCommand(cli);
      return;

    case "analyze":
      await analyzeCommand(cli);
      return;

    case "semantic":
      await semanticCommand(cli);
      return;

    case "frameworks":
      await frameworksCommand(cli);
      return;

    case "watch":
      await watchCommand(cli);
      return;

    case "inspect":
      await inspectCommand(cli);
      return;

    case "graph":
      await graphCommand(cli);
      return;

    case "trace":
      await traceCommand(cli);
      return;

    case "diff":
      await diffCommand(cli);
      return;

    case "stats":
      await statsCommand(cli);
      return;

    case "architecture":
      await architectureCommand(cli);
      return;

    case "explain":
      await capabilityCommand(cli, capabilityFromExplainCli(cli), { targetKey: "query" });
      return;

    case "impact":
      await capabilityCommand(cli, "ImpactAnalysis", { targetKey: "id" });
      return;

    case "evidence":
      await capabilityCommand(cli, "EvidencePack", { targetKey: "query", joinPositionals: true });
      return;

    case "implementation-plan":
      await capabilityCommand(cli, "ImplementationPlan", { targetKey: "task", joinPositionals: true });
      return;

    case "profile":
      await profileCommand(cli);
      return;

    case "ownership":
    case "hotspots":
    case "churn":
    case "cochanges":
    case "stability":
      await historyCommand({ ...cli, command: "history", positional: [cli.command, ...cli.positional] });
      return;

    case "health":
      await capabilityCommand(cli, "RepositoryHealth", { positionalRoot: true });
      return;

    case "repository-summary":
      await capabilityCommand(cli, "RepositorySummary", { positionalRoot: true });
      return;

    case "risk":
      await capabilityCommand(cli, "RiskAnalysis", { targetKey: "query" });
      return;

    case "request-trace":
      await capabilityCommand(cli, "RequestTrace", { targetKey: "query" });
      return;

    case "coverage":
      await coverageCommand(cli);
      return;

    case "report":
      await reportCommand(cli);
      return;

    case "search":
    case "find":
    case "locate":
      await searchCommand(cli);
      return;

    case "query":
      await queryCommand(cli);
      return;

    case "doctor":
      await doctorCommand(cli);
      return;

    case "export":
      await exportCommand(cli);
      return;

    case "mcp":
      await mcpCommand(cli);
      return;

    case "skills":
      await skillsCommand(cli);
      return;

    case "enhancer":
      await enhancerCommand(cli);
      return;

    case "semantics":
      await semanticsCommand(cli);
      return;

    case "history":
      await historyCommand(cli);
      return;

    case "validate":
      await validateCommand(cli);
      return;

    case "evaluate":
      await evaluateCommand(cli);
      return;

    case "leaderboard":
      await leaderboardCommand(cli);
      return;

    case "benchmark":
      await benchmarkCommand(cli);
      return;

    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;

    case "version":
    case "--version":
    case "-v":
      printVersion(cli);
      return;

    default:
      throw new OntolyCliError({
        code: "ONTOLY0001",
        message: `Unknown command: ${cli.command}`,
        suggestion: "Run ontoly --help to see available commands.",
        docs: "docs/cli.md",
      });
  }
}

async function initCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const result = await initializeOntolyProject(root);

  logger.success(`Initialized Ontoly at ${result.root}`);
  logger.info(`Config: ${result.configPath}`);
  logger.info(`Artifacts: ${result.directory}`);
}

async function buildCommand(cli: ParsedCli): Promise<void> {
  const threadRepository = readBuildThreadTask<RepositoryLocation>();

  if (threadRepository) {
    await buildRepository(cli, threadRepository);
    return;
  }

  const { cleanup, ...repository } = await prepareRepository(cli);
  const heapLimitMb = findHeapLimit();

  try {
    if (heapLimitMb === undefined) {
      await buildRepository(cli, repository);
    } else {
      await buildRepositoryInProcess(heapLimitMb, repository);
    }
  } finally {
    await cleanup();
  }
}

async function buildRepositoryInProcess(heapLimitMb: number, repository: RepositoryLocation): Promise<void> {
  const result = await runBuildProcess({
    cliUrl: import.meta.url,
    cliArguments: process.argv.slice(2),
    heapLimitMb,
    task: repository,
  });

  const limit = `a heap limit of ${heapLimitMb} MB, the most it uses on this machine`;

  switch (result.kind) {
    case "exited":
      process.exitCode = result.exitCode;
      return;

    case "out-of-memory":
      throw createOutOfMemoryError(`The build ran out of memory with ${limit}.`);

    case "aborted":
      throw createOutOfMemoryError(
        `Node.js aborted the build, usually because it ran out of memory. It had ${limit}. The output above names the cause.`,
      );
  }
}

function createOutOfMemoryError(message: string): OntolyCliError {
  return new OntolyCliError({
    code: "ONTOLY4003",
    message,
    suggestion: "Skip directories with `exclude` in ontoly.config.ts, or build on a machine with more memory.",
    docs: "docs/troubleshooting.md#a-build-runs-out-of-memory",
  });
}

async function buildRepository(cli: ParsedCli, repository: RepositoryLocation): Promise<void> {
  const outputDir = outputDirectoryForRepository(repository, flagString(cli, "output", "ontoly-output"));
  const writeCompilerArtifacts = !isOntolyOutputDirectory(outputDir);
  const isCompilerCacheEnabled = repository.source.kind === "local" && !flagBoolean(cli, "no-cache");
  let bundle: OntolyOutputBundle | undefined;

  const result = await buildSoftwareGraphWithArtifacts({
    root: repository.root,
    outputDir,
    write: repository.source.kind === "local" ? writeCompilerArtifacts : false,
    mode: flagBoolean(cli, "no-cache") ? "clean" : "incremental",
    cache: isCompilerCacheEnabled,
    cacheDir: compilerCacheDirectory(repository),
    workers: cli.flags.has("workers") ? flagNumber(cli, "workers", 1) : undefined,
    onProgress: createBuildProgressListener(cli),
    passes: await compilerPasses(),
  });
  const graph = result.graph ? graphForRepositorySource(result.graph, repository.source) : undefined;
  const semanticModel = semanticModelFromCompilerProducts(result.products, repository.source);
  const sourceSnapshot = repository.source.kind === "local" ? result.sourceSnapshot : undefined;
  let artifacts = result.artifacts;

  if (graph && result.status !== "failed" && writeCompilerArtifacts && repository.source.kind === "remote") {
    artifacts = await writeGraphArtifacts(graph, {
      root: repository.outputRoot,
      directory: outputDir,
    });
  }

  if (!graph || result.status === "failed") {
    if (flagBoolean(cli, "json")) {
      writeJsonOutput({
        status: result.status,
        source: sourceSummary(repository.source),
        files: result.discovery.files.length,
        nodes: 0,
        edges: 0,
        diagnostics: result.diagnostics.length,
        diagnosticEntries: result.diagnostics,
        artifacts,
        cache: serializeCompilerCache(result.cache),
        profile: result.profile,
      });
    } else {
      logger.info(`Indexed ${result.discovery.files.length} files`);
      logger.info("Built 0 nodes");
      logger.info("Generated 0 relationships");
      for (const diagnostic of result.diagnostics) {
        const location = diagnostic.span?.file ? ` (${diagnostic.span.file})` : "";
        const line = `[${diagnostic.code}] ${diagnostic.message}${location}`;
        if (diagnostic.severity === "error") {
          logger.error(line);
        } else {
          logger.warning(line);
        }
      }
    }
    logger.error("Build failed before a validated Software Graph was produced");
    process.exitCode = 1;
    return;
  }

  if (shouldWriteOutputBundle(cli, outputDir)) {
    bundle = await writeOutputBundle({
      outputRoot: repository.outputRoot,
      outputDir: outputDirectoryForRepository(
        repository,
        flagString(cli, "bundle-output", isOntolyOutputDirectory(outputDir) ? outputDir : "ontoly-output"),
      ),
      graph,
      semanticModel,
      sourceSnapshot,
      cli,
      source: repository.source,
      sharedFiles: findSharedBundleFiles(repository, isCompilerCacheEnabled),
    });
  }

  if (flagBoolean(cli, "json")) {
    writeJsonOutput({
      status: result.status,
      source: sourceSummary(repository.source),
      files: result.discovery.files.length,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      diagnostics: graph.diagnostics.length,
      hash: graph.metadata.deterministicHash,
      artifacts,
      outputBundle: bundle ? {
        directory: bundle.directory,
        files: bundle.files.length,
        communities: bundle.communities.length,
      } : undefined,
      cache: serializeCompilerCache(result.cache),
      profile: result.profile,
    });
    process.exitCode = result.status === "success" ? 0 : 1;
    return;
  }

  if (repository.source.kind === "remote") {
    logger.info(`Remote: ${repository.source.remote}`);
  }
  logger.info(`Indexed ${result.discovery.files.length} files`);
  logger.info(`Built ${graph.nodes.length} nodes${formatCounts(graph.nodes.map((node) => node.type))}`);
  logger.info(`Generated ${graph.edges.length} relationships${formatCounts(graph.edges.map((edge) => edge.type))}`);

  const duration = result.profile.durationMs;
  logger.success("Built Software Graph");
  logger.info(`Diagnostics: ${graph.diagnostics.length}`);
  logger.info(`Hash: ${graph.metadata.deterministicHash}`);
  logger.info(`Compiler cache: ${result.cache.hit ? "hit" : result.cache.reason}`);
  logger.success(`Build completed in ${(duration / 1000).toFixed(2)}s`);

  if (artifacts) {
    logger.info(`Graph: ${artifacts.graph}`);
    logger.info(`Diagnostics: ${artifacts.diagnostics}`);
    logger.info(`Semantic Index: ${artifacts.semanticIndex}`);
    logger.info(`Statistics: ${artifacts.statistics}`);
  }

  if (bundle) {
    logger.info(`Output bundle: ${bundle.directory}`);
    logger.info(`Output files: ${bundle.files.length}`);
    logger.info(`Communities: ${bundle.communities.length}`);
    if (!flagBoolean(cli, "no-html")) {
      logger.info(`HTML: ${bundle.directory}/html/graph.html`);
      logger.info(`HTML architecture: ${bundle.directory}/html/architecture.html`);
    }
  }
}

async function outputCommand(cli: ParsedCli): Promise<void> {
  const repository = await prepareRepository(cli);
  const outputDir = outputDirectoryForRepository(repository, flagString(cli, "output", "ontoly-output"));
  const isCompilerCacheEnabled = repository.source.kind === "local" && !flagBoolean(cli, "no-cache");

  try {
    const result = await buildSoftwareGraphWithArtifacts({
      root: repository.root,
      outputDir,
      write: false,
      mode: flagBoolean(cli, "no-cache") ? "clean" : "incremental",
      cache: isCompilerCacheEnabled,
      cacheDir: compilerCacheDirectory(repository),
      workers: cli.flags.has("workers") ? flagNumber(cli, "workers", 1) : undefined,
      onProgress: createBuildProgressListener(cli),
      passes: await compilerPasses(),
    });
    const graph = result.graph ? graphForRepositorySource(result.graph, repository.source) : undefined;
    const semanticModel = semanticModelFromCompilerProducts(result.products, repository.source);

    if (!graph || result.status === "failed") {
      throw new OntolyCliError({
        code: "ONTOLY4001",
        message: "Could not create ontoly-output because graph compilation failed.",
        suggestion: "Run ontoly build . --debug and resolve compiler diagnostics first.",
        docs: "docs/cli.md#output",
      });
    }

    const bundle = await writeOutputBundle({
      outputRoot: repository.outputRoot,
      outputDir,
      graph,
      semanticModel,
      sourceSnapshot: repository.source.kind === "local" ? result.sourceSnapshot : undefined,
      cli,
      source: repository.source,
      sharedFiles: findSharedBundleFiles(repository, isCompilerCacheEnabled),
    });

    if (flagBoolean(cli, "json")) {
      writeJsonOutput({
        source: sourceSummary(repository.source),
        directory: bundle.directory,
        files: bundle.files,
        communities: bundle.communities.length,
        graphHash: graph.metadata.deterministicHash,
      });
      return;
    }

    if (repository.source.kind === "remote") {
      logger.info(`Remote: ${repository.source.remote}`);
    }
    logger.success(`Compiled Ontoly output bundle: ${bundle.directory}`);
    logger.info(`Files: ${bundle.files.length}`);
    logger.info(`Communities: ${bundle.communities.length}`);
    logger.info(`Graph: ${bundle.directory}/SoftwareGraph.json`);
    logger.info(`HTML: ${bundle.directory}/html/graph.html`);
    logger.info(`HTML architecture: ${bundle.directory}/html/architecture.html`);
  } finally {
    await repository.cleanup();
  }
}

async function analyzeCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const outputDir = flagString(cli, "output", ".ontoly");
  const project = await writeSemanticModelArtifact(root, outputDir);
  const { validateTypeScriptSemanticModel } = await typeScriptSemantics();
  const validation = validateTypeScriptSemanticModel(project);
  const summary = semanticModelSummary(project);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput({
      ...summary,
      validation,
      path: semanticModelPath(root, outputDir),
    });
    process.exitCode = validation.ok ? 0 : 1;
    return;
  }

  logger.write("TypeScript Semantic Model");
  logger.write(`Files: ${summary.files}`);
  logger.write(`Symbols: ${summary.symbols}`);
  logger.write(`Classes: ${summary.classes}`);
  logger.write(`Functions: ${summary.functions}`);
  logger.write(`Methods: ${summary.methods}`);
  logger.write(`Imports: ${summary.imports}`);
  logger.write(`Exports: ${summary.exports}`);
  logger.write(`Calls: ${summary.calls}`);
  logger.write(`Decorators: ${summary.decorators}`);
  logger.write(`Hash: ${summary.hash}`);
  logger.write(`Semantic model: ${semanticModelPath(root, outputDir)}`);

  if (!validation.ok) {
    logger.warning(`Validation issues: ${validation.issues.length}`);
    process.exitCode = 1;
  }
}

async function semanticCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const outputDir = await artifactDirectoryForCli(cli, root);
  const project = await loadOrAnalyzeSemanticModel(root, outputDir);
  const format = flagString(cli, "format", flagBoolean(cli, "json") ? "json" : "summary");
  const { serializeTypeScriptProject, validateTypeScriptSemanticModel } = await typeScriptSemantics();

  if (format === "json") {
    writeJsonOutput(JSON.parse(serializeTypeScriptProject(project)));
    return;
  }

  const validation = validateTypeScriptSemanticModel(project);
  const summary = semanticModelSummary(project);

  logger.write("TypeScript Semantic Model");
  logger.write(`Version: ${summary.version}`);
  logger.write(`Files: ${summary.files}`);
  logger.write(`Symbols: ${summary.symbols}`);
  logger.write(`Classes: ${summary.classes}`);
  logger.write(`Interfaces: ${summary.interfaces}`);
  logger.write(`Functions: ${summary.functions}`);
  logger.write(`Methods: ${summary.methods}`);
  logger.write(`Imports: ${summary.imports}`);
  logger.write(`Exports: ${summary.exports}`);
  logger.write(`Calls: ${summary.calls}`);
  logger.write(`Decorators: ${summary.decorators}`);
  logger.write(`Types: ${summary.types}`);
  logger.write(`Hash: ${summary.hash}`);
  logger.write(`Validation: ${validation.ok ? "ok" : `${validation.issues.length} issues`}`);
}

async function frameworksCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const outputDir = await artifactDirectoryForCli(cli, root);
  // Loaded first, so that a missing graph fails before the sources are analyzed.
  const graph = await loadPersistedGraph({ ...cli, positional: [root] });
  const project = await loadOrAnalyzeSemanticModel(root, outputDir);
  const { createDefaultFrameworkRegistry } = await import("@0xsarwagya/ontoly-semantic");
  const registry = createDefaultFrameworkRegistry();
  const detections = registry.detect(project).filter((detection) => detection.detected);
  const coverage = analyzeSemanticCoverage(graph);
  const result = {
    repository: graph.repository.name,
    graphHash: graph.metadata.deterministicHash,
    coverage: coverage.summary.trustworthiness,
    frameworks: detections.map((detection) => ({
      name: detection.framework,
      analyzerId: detection.analyzerId,
      analyzerVersion: detection.analyzerVersion,
      confidence: detection.confidence,
      coverage: detection.coverage ?? 0,
      evidence: detection.evidence,
    })),
  };

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(result);
    return;
  }

  logger.write("Detected Frameworks");
  logger.write("");

  if (result.frameworks.length === 0) {
    logger.warning("No frameworks detected.");
    return;
  }

  for (const framework of result.frameworks) {
    logger.write(framework.name);
    logger.write(`Coverage: ${framework.coverage}%`);
    logger.write(`Analyzer Version: ${framework.analyzerVersion}`);
    logger.write("");
  }

  logger.write(`Graph Coverage: ${result.coverage}%`);
}

async function watchCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  logger.info(`Watching ${resolve(root)}`);

  watchSoftwareGraph({
    root,
    write: true,
    passes: await compilerPasses(),
    onBuild: (result) => {
      if (!result.graph) {
        for (const diagnostic of result.diagnostics) {
          const location = diagnostic.span?.file ? ` (${diagnostic.span.file})` : "";
          const line = `[${diagnostic.code}] ${diagnostic.message}${location}`;
          if (diagnostic.severity === "error") {
            logger.error(line);
          } else {
            logger.warning(line);
          }
        }
        logger.error("Build failed before a validated Software Graph was produced");
        return;
      }

      const duration = result.graph.metadata.durationMs ?? 0;
      logger.success(
        `Built ${result.graph.nodes.length} nodes and ${result.graph.edges.length} relationships in ${duration}ms`,
      );
    },
    onError: (error) => {
      logger.error(error instanceof Error ? error.message : String(error));
    },
  });
}

async function inspectCommand(cli: ParsedCli): Promise<void> {
  const { graph, freshness } = await loadGraphForReading(cli, { positionalRoot: false });
  const query = createQueryEngine(graph);
  const target = cli.positional[0];

  if (!target) {
    if (flagBoolean(cli, "json")) {
      const summary = { graph: summarizeGraph(graph), stats: query.stats() };
      writeJsonOutput(summary, freshness);
      return;
    }

    logger.write(summarizeGraph(graph));
    return;
  }

  const inspection = inspectTarget(query, target);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(inspection, freshness);
    return;
  }

  logger.write(formatInspection(inspection));
}

async function graphCommand(cli: ParsedCli): Promise<void> {
  const graph = await loadPersistedGraph(cli);
  const format = flagString(cli, "format", flagBoolean(cli, "json") ? "json" : "summary");

  if (format === "json") {
    writeJsonOutput(graph);
    return;
  }

  if (format === "mermaid") {
    logger.write(exportMermaid(graph));
    return;
  }

  if (format === "dot") {
    logger.write(exportDot(graph));
    return;
  }

  if (format === "graphml") {
    logger.write(exportGraphML(graph));
    return;
  }

  if (format === "html") {
    logger.write(createInteractiveHtmlGraph(graph));
    return;
  }

  logger.write(summarizeGraph(graph));
}

async function traceCommand(cli: ParsedCli): Promise<void> {
  const id = cli.positional[0];

  if (!id) {
    throw new OntolyCliError({
      code: "ONTOLY1001",
      message: "trace requires a node id or node name.",
      suggestion: "Run ontoly inspect <file-or-node> first, then pass the node id to ontoly trace.",
      docs: "docs/cli.md#trace",
    });
  }

  const { graph, freshness } = await loadGraphForReading(cli, { positionalRoot: false });
  const query = createQueryEngine(graph);
  const depth = Number(flagString(cli, "depth", "3"));
  const node = resolveNode(query, id);
  const trace = query.trace(node.id, { depth });

  if (flagString(cli, "format", "") === "mermaid") {
    logger.write(exportTraversalMermaid(trace));
    return;
  }

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(trace, freshness);
    return;
  }

  logger.write(formatTrace(trace));
}

async function diffCommand(cli: ParsedCli): Promise<void> {
  const [basePath, headPath] = cli.positional;

  if (!basePath || !headPath) {
    throw new OntolyCliError({
      code: "ONTOLY1050",
      message: "diff requires two Software Graph JSON files.",
      suggestion: "Run ontoly diff <base-graph.json> <head-graph.json> [--json].",
      docs: "docs/graph-diffing.md",
    });
  }

  const base = await loadGraphFile(basePath);
  const head = await loadGraphFile(headPath);
  const diff = diffSoftwareGraphs(base, head);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(diff);
    return;
  }

  logger.write(formatDiffSummary(diff));
}

async function loadGraphFile(path: string): Promise<SoftwareGraph> {
  const absolute = isAbsolute(path) ? path : resolve(process.cwd(), path);
  let contents: string;
  try {
    contents = await readFile(absolute, "utf8");
  } catch (error) {
    throw new OntolyCliError({
      code: "ONTOLY1051",
      message: `Could not read graph file: ${path}`,
      suggestion: "Verify the path exists and is a Software Graph JSON file produced by ontoly build.",
      docs: "docs/graph-diffing.md",
      cause: error,
    });
  }
  const graph = parseGraphFile(path, contents);
  if (!isSoftwareGraph(graph)) {
    throw new OntolyCliError({
      code: "ONTOLY2003",
      message: `${path} does not hold a complete Software Graph.`,
      suggestion: "Regenerate the artifact with ontoly build and try again.",
      docs: "docs/graph-diffing.md",
    });
  }
  return graph;
}

function parseGraphFile(path: string, contents: string): unknown {
  try {
    return JSON.parse(contents);
  } catch (error) {
    throw new OntolyCliError({
      code: "ONTOLY1052",
      message: `Graph file is not valid JSON: ${path}`,
      suggestion: "Regenerate the artifact with ontoly build and try again.",
      docs: "docs/graph-diffing.md",
      cause: error,
    });
  }
}

function formatDiffSummary(diff: GraphDiff): string {
  const lines: string[] = [];
  lines.push("Software Graph Diff");
  lines.push(`Base hash: ${diff.baseHash}`);
  lines.push(`Head hash: ${diff.headHash}`);
  lines.push("");
  lines.push(`Nodes: +${diff.summary.addedNodeCount} -${diff.summary.removedNodeCount} ~${diff.summary.modifiedNodeCount} (=${diff.summary.unchangedNodeCount})`);
  lines.push(`Edges: +${diff.summary.addedEdgeCount} -${diff.summary.removedEdgeCount} (=${diff.summary.unchangedEdgeCount})`);

  if (diff.addedNodes.length > 0) {
    lines.push("");
    lines.push("Added nodes:");
    for (const node of diff.addedNodes.slice(0, 20)) {
      lines.push(`  + ${node.id}`);
    }
    if (diff.addedNodes.length > 20) {
      lines.push(`  ... ${diff.addedNodes.length - 20} more`);
    }
  }

  if (diff.removedNodes.length > 0) {
    lines.push("");
    lines.push("Removed nodes:");
    for (const node of diff.removedNodes.slice(0, 20)) {
      lines.push(`  - ${node.id}`);
    }
    if (diff.removedNodes.length > 20) {
      lines.push(`  ... ${diff.removedNodes.length - 20} more`);
    }
  }

  if (diff.modifiedNodes.length > 0) {
    lines.push("");
    lines.push("Modified nodes:");
    for (const modified of diff.modifiedNodes.slice(0, 20)) {
      lines.push(`  ~ ${modified.id} [${modified.changedFields.join(", ")}]`);
    }
    if (diff.modifiedNodes.length > 20) {
      lines.push(`  ... ${diff.modifiedNodes.length - 20} more`);
    }
  }

  return lines.join("\n");
}

async function statsCommand(cli: ParsedCli): Promise<void> {
  const graph = await loadPersistedGraph(cli);
  const stats = createQueryEngine(graph).stats();

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(stats);
    return;
  }

  logger.write(formatStats(stats));
}

async function architectureCommand(cli: ParsedCli): Promise<void> {
  const graph = await loadPersistedGraph(cli);
  const query = createQueryEngine(graph);
  const summary = architectureSummary(query);
  const format = flagString(cli, "format", "");

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(summary);
    return;
  }

  if (format === "mermaid") {
    logger.write(architectureMermaid(query));
    return;
  }

  if (format === "html") {
    logger.write(createInteractiveHtmlGraph(architectureGraph(query), {
      title: `${graph.repository.name} Software Graph Explorer`,
      maxNodes: flagNumber(cli, "max-nodes", 1200),
      maxEdges: flagNumber(cli, "max-edges", 2400),
      includeIsolatedNodes: false,
    }));
    return;
  }

  logger.write(formatArchitectureSummary(summary));
}

async function capabilityCommand(
  cli: ParsedCli,
  capability: CapabilityName,
  options: {
    readonly targetKey?: "id" | "query" | "task" | undefined;
    readonly joinPositionals?: boolean | undefined;
    readonly positionalRoot?: boolean | undefined;
  } = {},
): Promise<void> {
  const { graph, freshness } = await loadGraphForReading(cli, { positionalRoot: options.positionalRoot ?? false });
  const input = capabilityInputFromCli(cli, options);
  const engine = await createCapabilityEngineForCli(cli, graph, capability, input);
  if (capability === "ImplementationPlan" && !flagBoolean(cli, "json")) {
    logger.info("implementation-plan: running bounded planner");
  }
  const result = engine.execute(capability, input);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(capabilityResultToJson(result), freshness);
    return;
  }

  if (capability === "ImplementationPlan") {
    logger.info(`implementation-plan: ${formatCapabilityBudgetStatus(result.statistics.budget)}`);
  }
  logger.write(formatCapabilityResult(capability, result));
}

async function profileCommand(cli: ParsedCli): Promise<void> {
  const target = cli.positional[0] ?? "";
  const capability = capabilityFromProfileTarget(target);
  if (!capability) {
    throw new OntolyCliError({
      code: "ONTOLY_PROFILE_TARGET_REQUIRED",
      message: "Profile requires a supported capability target.",
      suggestion: "Run ontoly profile implementation-plan \"task\", ontoly profile evidence \"query\", or ontoly profile impact <node-id-or-query>.",
    });
  }

  const profileCli: ParsedCli = {
    ...cli,
    positional: cli.positional.slice(1),
  };
  if (!flagBoolean(cli, "json")) {
    logger.info(`profile ${target}: loading graph`);
  }
  const graph = await loadPersistedGraph(profileCli, { positionalRoot: false });
  const input = capabilityInputFromCli(profileCli, capabilityProfileInputOptions(capability));
  const engine = await createCapabilityEngineForCli(profileCli, graph, capability, input);
  if (!flagBoolean(cli, "json")) {
    logger.info(`profile ${target}: executing bounded capability`);
  }
  const startedAt = Date.now();
  const result = engine.execute(capability, input);
  const durationMs = Date.now() - startedAt;
  const profile: CapabilityProfileReport = {
    capability,
    durationMs,
    summary: result.summary,
    confidence: result.confidence,
    budget: result.statistics.budget ?? {},
    stages: result.statistics.profile ?? [],
    hotspots: capabilityProfileHotspots(capability),
    diagnostics: result.diagnostics,
  };

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(profile);
    return;
  }

  logger.write(formatProfileResult(profile));
}

function capabilityFromProfileTarget(value: string): CapabilityName | undefined {
  switch (value) {
    case "implementation-plan":
    case "ImplementationPlan":
      return "ImplementationPlan";
    case "evidence":
    case "evidence-pack":
    case "EvidencePack":
      return "EvidencePack";
    case "impact":
    case "ImpactAnalysis":
      return "ImpactAnalysis";
    default:
      return undefined;
  }
}

function capabilityProfileInputOptions(capability: CapabilityName): {
  readonly targetKey?: "id" | "query" | "task" | undefined;
  readonly joinPositionals?: boolean | undefined;
} {
  if (capability === "ImplementationPlan") {
    return { targetKey: "task", joinPositionals: true };
  }
  if (capability === "EvidencePack") {
    return { targetKey: "query", joinPositionals: true };
  }
  return { targetKey: "id", joinPositionals: true };
}

function capabilityProfileHotspots(capability: CapabilityName): readonly string[] {
  if (capability === "ImplementationPlan") {
    return [
      "intent resolution: Semantic Index candidate ranking",
      "scoped impact: bounded adjacency traversal over implementation relationships",
      "previous hotspot guarded: semantic boundary expansion no longer runs query.walk before budgets apply",
    ];
  }
  return [
    "intent resolution: Semantic Index candidate ranking",
    "graph traversal: bounded relationship expansion",
  ];
}

function capabilityFromExplainCli(cli: ParsedCli): CapabilityName {
  return cli.positional.length > 0 || cli.flags.has("query") || cli.flags.has("id")
    ? "FeatureTouchpoints"
    : "ArchitectureSummary";
}

function capabilityInputFromCli(
  cli: ParsedCli,
  options: {
    readonly targetKey?: "id" | "query" | "task" | undefined;
    readonly joinPositionals?: boolean | undefined;
  },
): JsonObject {
  const input: Record<string, string | number> = {};
  const depth = flagNumber(cli, "depth", -1);
  const limit = flagNumber(cli, "limit", -1);
  const budget = flagNumber(cli, "budget", -1);
  const timeoutMs = flagNumber(cli, "timeout-ms", -1);
  const maxTime = flagNumber(cli, "max-time", -1);
  const maxTimeMs = flagNumber(cli, "max-time-ms", -1);
  const maxNodes = flagNumber(cli, "max-nodes", -1);
  const maxEdges = flagNumber(cli, "max-edges", -1);
  const maxDepth = flagNumber(cli, "max-depth", -1);
  const maxEvidence = flagNumber(cli, "max-evidence", -1);
  const mode = flagString(cli, "mode", "");

  if (depth >= 0) {
    input.depth = depth;
  }
  if (limit >= 0) {
    input.limit = limit;
  }
  if (budget >= 0) {
    input.budget = budget;
  }
  if (timeoutMs >= 0) {
    input.timeoutMs = timeoutMs;
  }
  if (maxTime >= 0) {
    input.maxTime = maxTime;
  }
  if (maxTimeMs >= 0) {
    input.maxTimeMs = maxTimeMs;
  }
  if (maxNodes >= 0) {
    input.maxNodes = maxNodes;
  }
  if (maxEdges >= 0) {
    input.maxEdges = maxEdges;
  }
  if (maxDepth >= 0) {
    input.maxDepth = maxDepth;
  }
  if (maxEvidence >= 0) {
    input.maxEvidence = maxEvidence;
  }
  if (mode) {
    input.mode = mode;
  }

  if (!options.targetKey) {
    return input;
  }

  const flagValue = flagString(cli, options.targetKey, "");
  const explicit = flagValue || flagString(cli, "id", "") || flagString(cli, "query", "") || flagString(cli, "task", "");
  const positional = options.joinPositionals ? cli.positional.join(" ") : cli.positional[0] ?? "";
  const value = explicit || positional;

  if (value) {
    input[options.targetKey] = value;
  }

  return input;
}

async function coverageCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const outputDir = flagString(cli, "output", ".ontoly");
  const { graph, freshness } = await loadGraphForReading(cli);
  const report = analyzeSemanticCoverage(graph);
  await writeCoverageArtifacts(root, outputDir, report);

  const format = flagString(cli, "format", flagBoolean(cli, "json") ? "json" : "human");

  if (format === "json") {
    writeJsonOutput(report, freshness);
    return;
  }

  if (format === "markdown") {
    logger.write(formatCoverageMarkdown(report));
    return;
  }

  logger.write(formatCoverageHuman(report));
}

async function reportCommand(cli: ParsedCli): Promise<void> {
  const target = cli.positional[0] ?? "summary";
  const graph = await loadPersistedGraph(cli, { positionalRoot: false });
  const query = createQueryEngine(graph);
  const report = createReport(query, target);
  const format = flagString(cli, "format", flagBoolean(cli, "json") ? "json" : "markdown");

  if (format === "json") {
    writeJsonOutput(report);
    return;
  }

  if (format === "mermaid") {
    logger.write(reportMermaid(query, target));
    return;
  }

  logger.write(formatReport(report));
}

async function searchCommand(cli: ParsedCli): Promise<void> {
  const queryText = cli.positional.join(" ").trim() || flagString(cli, "query", "");
  if (!queryText) {
    throw new OntolyCliError({
      code: "ONTOLY1010",
      message: `${cli.command} requires a concept or symbol query.`,
      suggestion: `Run ontoly ${cli.command} "authentication" or ontoly ${cli.command} "Plan Definition Resource".`,
      docs: "docs/cli.md#search",
    });
  }

  // Search needs only the index. Parsing the graph is for checking the index against it, or rebuilding it.
  const root = rootFromCli(cli, { positional: false });
  const [persistedIndex, freshness] = await Promise.all([
    loadCurrentSemanticIndex({ root: resolve(root), directory: await artifactDirectoryForCli(cli, root) }),
    checkGraphFreshnessForCli(cli, root),
  ]);
  const index = persistedIndex
    ?? await loadSemanticIndexForCli(cli, await loadPersistedGraph(cli, { positionalRoot: false }));
  const category = searchCategoryFromCli(cli);
  const limit = flagNumber(cli, "limit", 10);
  const result = executeSearch(index, queryText, category, limit, cli.command);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(searchResultToJson(result), freshness);
    return;
  }

  logger.write(formatSearchResult(result));
}

async function queryCommand(cli: ParsedCli): Promise<void> {
  const [operation, target] = cli.positional;

  if (!operation) {
    throw new OntolyCliError({
      code: "ONTOLY1002",
      message: "query requires an operation.",
      suggestion: "Use one of: callers, callees, dependencies, dependents, find, routes, frameworks, configuration, cycles.",
      docs: "docs/query-engine.md",
    });
  }

  const { graph, freshness } = await loadGraphForReading(cli, { positionalRoot: false });
  const query = createQueryEngine(graph);
  const result = executeQueryOperation(query, operation, target, Number(flagString(cli, "depth", "3")));

  if (flagBoolean(cli, "json")) {
    writeJsonOutput(result, freshness);
    return;
  }

  logger.write(formatQueryResult(operation, result, graph.repository.testPaths));
}

async function doctorCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const { SOURCE_LANGUAGES } = await import("./languages");
  const [repositoryReport, driftFindings] = await Promise.all([
    doctorRepository(root, SOURCE_LANGUAGES),
    checkInstallDrift(cliVersion(), process.env.PATH ?? ""),
  ]);
  const { languages, support } = repositoryReport;
  const checks = [...repositoryReport.checks, ...driftFindings.map((finding) => finding.check)];
  const recommendations = [
    ...doctorRecommendations(repositoryReport.checks, support),
    ...driftFindings.flatMap((finding) => (finding.recommendation === null ? [] : [finding.recommendation])),
  ];
  const ok = isDoctorPassing(checks);

  if (flagBoolean(cli, "json")) {
    writeJsonOutput({ checks, recommendations, languages, support });
    process.exitCode = ok ? 0 : 1;
    return;
  }

  for (const check of checks) {
    if (check.ok) {
      logger.success(`${check.name}: ${check.message}`);
    } else {
      logger.warning(`${check.name}: ${check.message}`);
    }
  }

  logger.write("");
  for (const entry of languages) {
    logger.write(formatLanguageInventory(entry));
  }
  logger.write(`Language support: ${support}`);

  if (recommendations.length > 0) {
    logger.write("");
    logger.write("Recommendations:");
    for (const recommendation of recommendations) {
      logger.write(`- ${recommendation}`);
    }
  }

  process.exitCode = ok ? 0 : 1;
}

async function exportCommand(cli: ParsedCli): Promise<void> {
  const target = cli.positional[0] ?? "software-graph.json";
  const graph = await loadPersistedGraph(cli, { positionalRoot: false });
  await writeFile(resolve(target), `${JSON.stringify(graph, null, 2)}\n`, "utf8");
  logger.success(`Exported graph to ${resolve(target)}`);
}

async function mcpCommand(cli: ParsedCli): Promise<void> {
  const root = rootFromCli(cli);
  const directory = await artifactDirectoryForCli(cli, root);
  const graphPaths = getGraphArtifactPaths({ root: resolve(root), directory });
  // Read before the graph, so a rebuild that lands while it loads still counts as a change.
  const graphModifiedMs = await readGraphModifiedTime(graphPaths);
  const [graph] = await Promise.all([loadOrBuildGraph(cli), checkGraphFreshnessForCli(cli, root)]);

  if (flagBoolean(cli, "list")) {
    writeJsonOutput(createMcpRuntime(graph).capabilities);
    return;
  }

  const getRuntimeForGraphOnDisk = followGraphFile(
    graphPaths,
    { runtime: await createMcpRuntimeForGraph(cli, root, directory, graph), graphModifiedMs },
    async () => createMcpRuntimeForGraph(cli, root, directory, await loadGraph({ root, directory })),
  );

  const toolServer: McpToolServer = {
    serverInfo: { name: "ontoly", version: cliVersion() },
    listTools: async () => (await getRuntimeForGraphOnDisk()).capabilities,
    callTool: async (name, input) => {
      // Checked per request: sources change while the server runs, and the graph file's mtime does not show it.
      const freshness = checkGraphFreshness(root, directory);
      const outcome = executeMcpRequest(await getRuntimeForGraphOnDisk(), { capability: name as McpCapabilityName, input });
      return { ...outcome, payload: attachOutputMetadata(outcome.payload, await freshness) };
    },
  };

  process.stderr.write("info    Ontoly MCP server started on stdio. Send MCP JSON-RPC, or one {capability, input} request per line.\n");

  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const reply = line.trim() ? await answerMcpLine(toolServer, line) : undefined;
    if (reply !== undefined) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  }
}

async function answerMcpLine(server: McpToolServer, line: string): Promise<unknown> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return attachOutputMetadata(serializeMcpError(error), undefined);
  }

  if (isJsonRpcMessage(message)) {
    return answerJsonRpcMessage(server, message);
  }

  const request = (message ?? {}) as { readonly capability?: unknown; readonly input?: unknown };
  return (await server.callTool(String(request.capability), toJsonObject(request.input) ?? {})).payload;
}

async function createMcpRuntimeForGraph(
  cli: ParsedCli,
  root: string,
  directory: string,
  graph: SoftwareGraph,
): Promise<McpRuntime> {
  // Searches and capabilities ask for the graph's semantic index on every request. Loading the persisted one
  // makes them all reuse it; if it can't be loaded, the first request builds it once.
  await loadOrCreateSemanticIndex({ root: resolve(root), directory }, graph).catch(() => undefined);
  return createMcpRuntime(graph, { history: await loadHistoryArtifactNearGraph(cli, root) });
}

/**
 * The runtime for the graph on disk, reloaded when `ontoly build` rewrites the graph file under the running server.
 * A graph that does not load yet, such as one still being written, keeps the last runtime until the next request.
 */
function followGraphFile(
  graphPaths: GraphArtifactPaths,
  loaded: { readonly runtime: McpRuntime; readonly graphModifiedMs: number | undefined },
  loadRuntime: () => Promise<McpRuntime>,
): () => Promise<McpRuntime> {
  let { runtime, graphModifiedMs } = loaded;
  return async () => {
    const modifiedMs = await readGraphModifiedTime(graphPaths);
    if (modifiedMs !== graphModifiedMs) {
      const reloaded = await loadRuntime().catch(() => undefined);
      if (reloaded) {
        runtime = reloaded;
        graphModifiedMs = modifiedMs;
      }
    }
    return runtime;
  };
}

async function readGraphModifiedTime(paths: GraphArtifactPaths): Promise<number | undefined> {
  const stats = await stat(paths.graph).catch(() => stat(paths.legacyGraph)).catch(() => undefined);
  return stats?.mtimeMs;
}

function executeMcpRequest(runtime: McpRuntime, request: McpCapabilityRequest): McpToolOutcome {
  try {
    return { payload: runtime.execute(request), isError: false };
  } catch (error) {
    return { payload: serializeMcpError(error), isError: true };
  }
}

async function skillsCommand(cli: ParsedCli): Promise<void> {
  const action = cli.positional[0] ?? "list";

  switch (action) {
    case "list": {
      const skills = await listOntolySkills(process.cwd());
      if (flagBoolean(cli, "json")) {
        writeJsonOutput({ skills });
        return;
      }

      logger.write("Ontoly Skills");
      logger.write("");
      for (const skill of skills) {
        logger.write(`${skill.id.padEnd(24)} ${skill.version.padEnd(7)} ${skill.capabilities.join(", ")}`);
      }
      logger.write("");
      logger.write(`${skills.length} skills`);
      return;
    }

    case "validate": {
      const global = flagBoolean(cli, "global");
      const output = flagString(cli, "output", "") || undefined;
      if (global && output) {
        throw new OntolyCliError({
          code: "ONTOLY3002",
          message: "--output cannot be combined with --global.",
          suggestion: "Drop --output; --global prints one result per skills directory.",
          docs: "docs/skills-validation.md",
        });
      }

      const reports = global
        ? await validateInstalledOntolySkills({ cliVersion: cliVersion() })
        : [await validateOntolySkills(process.cwd(), { output, cliVersion: cliVersion() })];
      if (flagBoolean(cli, "json")) {
        writeJsonOutput(global ? reports : reports[0]);
      } else if (reports.length === 0) {
        logger.write(`No Ontoly skills installed in ${userSkillsRoots().join(", ")}.`);
      } else {
        logger.write(reports.map((report) => formatSkillValidation(report, output)).join("\n\n"));
      }
      if (
        (flagBoolean(cli, "ci") || flagBoolean(cli, "strict")) &&
        (reports.length === 0 || reports.some((report) => report.status === "FAIL"))
      ) {
        process.exitCode = 1;
      }
      return;
    }

    case "doctor": {
      const report = await doctorOntolySkills(process.cwd(), { cliVersion: cliVersion() });
      if (flagBoolean(cli, "json")) {
        writeJsonOutput(report);
        return;
      }

      logger.write(`Skills doctor: ${report.status}`);
      logger.write("");
      for (const recommendation of report.recommendations) {
        logger.write(`- ${recommendation}`);
      }
      if ((flagBoolean(cli, "ci") || flagBoolean(cli, "strict")) && report.status === "FAIL") {
        process.exitCode = 1;
      }
      return;
    }

    default:
      throw new OntolyCliError({
        code: "ONTOLY3001",
        message: `Unknown skills command: ${action}`,
        suggestion: "Use one of: list, validate, doctor.",
        docs: "docs/agent-skills.md",
      });
  }
}

async function enhancerCommand(cli: ParsedCli): Promise<void> {
  const action = cli.positional[0] ?? "list";
  const enhancers = defaultCliEnhancers();
  const manifests = await discoverEnhancerManifests({ root: process.cwd() });

  switch (action) {
    case "list": {
      const result = {
        builtIn: enhancers.map((enhancer) => enhancer.manifest()),
        discovered: manifests.map((manifest) => ({
          path: manifest.path,
          manifest: manifest.manifest,
          issues: manifest.issues,
        })),
      };

      if (flagBoolean(cli, "json")) {
        writeJsonOutput(result);
        return;
      }

      logger.write("Ontoly Enhancers");
      logger.write("");
      for (const enhancer of enhancers) {
        logger.write(`${enhancer.id.padEnd(26)} ${enhancer.version.padEnd(8)} ${enhancer.produces.map((artifact) => artifact.id).join(", ")}`);
      }
      if (manifests.length > 0) {
        logger.write("");
        logger.write("Discovered manifests");
        for (const manifest of manifests) {
          logger.write(`${manifest.manifest.id.padEnd(26)} ${manifest.manifest.version.padEnd(8)} ${manifest.path}`);
        }
      }
      logger.write("");
      logger.write(`${enhancers.length} built-in enhancer(s), ${manifests.length} discovered manifest(s)`);
      return;
    }

    case "inspect": {
      const id = cli.positional[1];
      if (!id) {
        throw new OntolyCliError({
          code: "ONTOLY5001",
          message: "enhancer inspect requires an enhancer id.",
          suggestion: "Run ontoly enhancer list, then inspect one of the listed ids.",
          docs: "docs/enhancers.md",
        });
      }
      const manifest = enhancerManifestById(enhancers, manifests.map((entry) => entry.manifest), id);
      if (!manifest) {
        throw new OntolyCliError({
          code: "ONTOLY5002",
          message: `Enhancer not found: ${id}`,
          suggestion: "Run ontoly enhancer list to see built-in and discovered enhancers.",
          docs: "docs/enhancers.md",
        });
      }
      writeJsonOutput(manifest);
      return;
    }

    case "graph": {
      const format = flagString(cli, "format", flagBoolean(cli, "json") ? "json" : "mermaid");
      if (!["json", "mermaid", "dot"].includes(format)) {
        throw new OntolyCliError({
          code: "ONTOLY5003",
          message: `Unsupported enhancer graph format: ${format}`,
          suggestion: "Use --format mermaid, --format dot, or --format json.",
          docs: "docs/enhancers.md#pipeline-visualization",
        });
      }
      const pipeline = visualizeEnhancerPipeline(enhancers, format as "json" | "mermaid" | "dot");
      if (format === "json") {
        writeJsonOutput(JSON.parse(pipeline));
      } else {
        logger.write(pipeline.trimEnd());
      }
      return;
    }

    case "doctor":
    case "validate": {
      const graph = await maybeLoadGraphForEnhancerValidation(cli);
      const context = graph
        ? createDefaultEnhancerContext({
          graph,
          semanticIndex: await loadSemanticIndexForGraph(cli, graph),
          logger: enhancerLoggerFromCli(),
        })
        : undefined;
      const issues = [
        ...validateEnhancers(enhancers, context),
        ...manifests.flatMap((manifest) => manifest.issues),
      ].sort(compareEnhancerIssuesForCli);
      const status = issues.some((issue) => issue.severity === "error") ? "FAIL" : "PASS";
      const result = {
        status,
        builtIn: enhancers.length,
        discovered: manifests.length,
        issues,
      };

      if (flagBoolean(cli, "json")) {
        writeJsonOutput(result);
      } else {
        logger.write(`Enhancer ${action}: ${status}`);
        logger.write("");
        if (issues.length === 0) {
          logger.success("No enhancer issues found.");
        } else {
          for (const issue of issues) {
            logger.write(`${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`);
          }
        }
      }

      if ((flagBoolean(cli, "ci") || flagBoolean(cli, "strict")) && status === "FAIL") {
        process.exitCode = 1;
      }
      return;
    }

    case "run": {
      const target = cli.positional[1] ?? "all";
      const root = enhancerRootFromCli(cli, 2);
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const selected = selectEnhancersForRun(enhancers, target);
      const outputDir = flagString(cli, "output", ".ontoly");
      const cache = await createFileEnhancerCache(resolve(root), outputDir);
      const context = createDefaultEnhancerContext({
        graph,
        semanticIndex: await loadSemanticIndexForGraph(cli, graph),
        configuration: enhancerConfigurationFromCli(cli, target),
        logger: enhancerLoggerFromCli(),
        cache,
      });
      const result = await runEnhancerPipeline({
        enhancers: selected,
        context,
        parallel: !flagBoolean(cli, "no-parallel"),
        incremental: !flagBoolean(cli, "no-cache"),
      });
      const summaryPath = await writeEnhancerArtifacts(resolve(root), outputDir, result);

      if (flagBoolean(cli, "json")) {
        writeJsonOutput({
          ...enhancerPipelineResultToJson(result),
          output: summaryPath,
        });
        return;
      }

      logger.success(`Ran ${result.executions.length} enhancer(s)`);
      logger.info(`Artifacts: ${result.artifacts.length}`);
      logger.info(`Hash: ${result.deterministicHash}`);
      logger.info(`Summary: ${summaryPath}`);
      for (const execution of result.executions) {
        logger.write(`${execution.status.padEnd(8)} ${execution.enhancerId} (${execution.artifacts.map((artifact) => artifact.descriptor.id).join(", ") || "no artifacts"})`);
      }
      return;
    }

    default:
      throw new OntolyCliError({
        code: "ONTOLY5000",
        message: `Unknown enhancer command: ${action}`,
        suggestion: "Use one of: list, inspect, run, graph, doctor, validate.",
        docs: "docs/enhancers.md",
      });
  }
}

async function semanticsCommand(cli: ParsedCli): Promise<void> {
  const knownActions = new Set(["build", "inspect", "validate"]);
  const first = cli.positional[0];
  const action = first && knownActions.has(first) ? first : "build";
  const positionalIndex = action === "build" && first !== "build" ? 0 : 1;
  const root = action === "inspect" ? flagString(cli, "root", ".") : semanticsRootFromCli(cli, positionalIndex);
  const outputDir = flagString(cli, "output", ".ontoly");

  switch (action) {
    case "build": {
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const semanticIndex = await loadSemanticIndexForGraph(cli, graph);
      const cache = await createFileEnhancerCache(resolve(root), outputDir);
      const context = createDefaultEnhancerContext({
        graph,
        semanticIndex,
        logger: enhancerLoggerFromCli(),
        cache,
      });
      const result = await runEnhancerPipeline({
        enhancers: [createSemanticsEnhancer()],
        context,
        parallel: false,
        incremental: !flagBoolean(cli, "no-cache"),
      });
      const summaryPath = await writeEnhancerArtifacts(resolve(root), outputDir, result);
      const artifact = result.artifacts.find((item) => item.descriptor.id === "Semantics");
      const artifactPath = join(resolve(root), outputDir, "enhancers", "artifacts", "semantics.json");

      if (flagBoolean(cli, "json")) {
        writeJsonOutput({
          status: artifact ? "PASS" : "FAIL",
          output: artifactPath,
          summary: summaryPath,
          graphHash: graph.metadata.deterministicHash,
          artifactHash: artifact?.hash,
          statistics: artifact && typeof artifact.data === "object" && artifact.data && !Array.isArray(artifact.data)
            ? (artifact.data as JsonObject).statistics
            : {},
        });
        return;
      }

      if (!artifact) {
        throw new OntolyCliError({
          code: "ONTOLY5301",
          message: "Semantics enhancer did not produce a Semantics artifact.",
          suggestion: "Run ontoly enhancer validate --with-graph to inspect enhancer configuration.",
          docs: "docs/enhancers.md",
        });
      }

      logger.success("Built semantics artifact");
      logger.info(`Graph: ${graph.metadata.deterministicHash}`);
      logger.info(`Artifact: ${artifactPath}`);
      logger.info(`Hash: ${artifact.hash}`);
      logger.info(`Summary: ${summaryPath}`);
      return;
    }

    case "inspect": {
      const query = cli.positional[positionalIndex] ?? flagString(cli, "query", "");
      const artifact = await loadSemanticsArtifactForCli(root, outputDir);

      if (!query) {
        const summary = semanticsArtifactSummary(artifact);
        if (flagBoolean(cli, "json")) {
          writeJsonOutput(summary);
        } else {
          logger.write(formatSemanticsSummary(summary));
        }
        return;
      }

      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const semanticIndex = await loadSemanticIndexForGraph(cli, graph);
      const intelligence = createIntelligence(graph, { semanticIndex, semantics: artifact });
      const context = {
        query,
        expansion: intelligence.expand(query),
        features: intelligence.feature(query),
        evidence: intelligence.evidence(query),
      };
      writeJsonOutput(context);
      return;
    }

    case "validate": {
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const artifact = await loadSemanticsArtifactForCli(root, outputDir);
      const issues = validateSemanticsArtifact(artifact, graph);
      const status = issues.some((issue) => issue.severity === "error") ? "FAIL" : "PASS";
      const result = {
        status,
        graphHash: graph.metadata.deterministicHash,
        semanticsHash: artifact.deterministicHash,
        issues,
      };

      if (flagBoolean(cli, "json")) {
        writeJsonOutput(result);
      } else {
        logger.write(`Semantics validation: ${status}`);
        if (issues.length === 0) {
          logger.success("Semantics artifact is compatible with the current Software Graph.");
        } else {
          for (const issue of issues) {
            logger.write(`${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`);
          }
        }
      }

      if ((flagBoolean(cli, "ci") || flagBoolean(cli, "strict")) && status === "FAIL") {
        process.exitCode = 1;
      }
      return;
    }

    default:
      throw new OntolyCliError({
        code: "ONTOLY5300",
        message: `Unknown semantics command: ${action}`,
        suggestion: "Use one of: build, inspect, validate.",
        docs: "docs/semantic-intelligence.md",
      });
  }
}

async function historyCommand(cli: ParsedCli): Promise<void> {
  const knownActions = new Set(["build", "inspect", "validate", "feature", "ownership", "hotspots", "churn", "cochanges", "stability"]);
  const first = cli.positional[0];
  const action = first && knownActions.has(first) ? first : "inspect";
  const root = historyRootFromCli(cli, action === "build" || action === "validate" ? 1 : -1);
  const outputDir = flagString(cli, "output", ".ontoly");
  const limit = flagNumber(cli, "limit", 10);

  switch (action) {
    case "build": {
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const semanticIndex = await loadSemanticIndexForGraph(cli, graph);
      const cache = await createFileEnhancerCache(resolve(root), outputDir);
      const context = createDefaultEnhancerContext({
        graph,
        semanticIndex,
        logger: enhancerLoggerFromCli(),
        cache,
        configuration: {
          historyRoot: resolve(root),
        },
      });
      const result = await runEnhancerPipeline({
        enhancers: [createHistoryEnhancer()],
        context,
        parallel: false,
        incremental: !flagBoolean(cli, "no-cache"),
      });
      const summaryPath = await writeEnhancerArtifacts(resolve(root), outputDir, result);
      const artifact = result.artifacts.find((item) => item.descriptor.id === "History");
      const artifactsRoot = join(resolve(root), outputDir, "enhancers", "artifacts");

      if (flagBoolean(cli, "json")) {
        writeJsonOutput({
          status: artifact ? "PASS" : "FAIL",
          outputs: {
            history: join(artifactsRoot, "history.json"),
            ownership: join(artifactsRoot, "ownership.json"),
            hotspots: join(artifactsRoot, "hotspots.json"),
            cochanges: join(artifactsRoot, "cochanges.json"),
            drift: join(artifactsRoot, "drift.json"),
          },
          summary: summaryPath,
          graphHash: graph.metadata.deterministicHash,
          artifactHash: artifact?.hash,
        });
        return;
      }

      if (!artifact) {
        throw new OntolyCliError({
          code: "ONTOLY5401",
          message: "History enhancer did not produce a History artifact.",
          suggestion: "Run ontoly enhancer validate --with-graph to inspect enhancer configuration.",
          docs: "docs/repository-intelligence.md",
        });
      }

      logger.success("Built repository intelligence artifacts");
      logger.info(`Graph: ${graph.metadata.deterministicHash}`);
      logger.info(`History: ${join(artifactsRoot, "history.json")}`);
      logger.info(`Ownership: ${join(artifactsRoot, "ownership.json")}`);
      logger.info(`Hotspots: ${join(artifactsRoot, "hotspots.json")}`);
      logger.info(`Co-changes: ${join(artifactsRoot, "cochanges.json")}`);
      logger.info(`Drift: ${join(artifactsRoot, "drift.json")}`);
      logger.info(`Hash: ${artifact.hash}`);
      logger.info(`Summary: ${summaryPath}`);
      return;
    }

    case "validate": {
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const artifact = await loadHistoryArtifactForCli(root, outputDir);
      const issues = validateHistoryArtifact(artifact, graph);
      const status = issues.some((issue) => issue.severity === "error") ? "FAIL" : "PASS";
      const result = {
        status,
        graphHash: graph.metadata.deterministicHash,
        historyHash: artifact.deterministicHash,
        issues,
      };

      if (flagBoolean(cli, "json")) {
        writeJsonOutput(result);
      } else {
        logger.write(`History validation: ${status}`);
        if (issues.length === 0) {
          logger.success("History artifact is compatible with the current Software Graph.");
        } else {
          for (const issue of issues) {
            logger.write(`${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`);
          }
        }
      }

      if ((flagBoolean(cli, "ci") || flagBoolean(cli, "strict")) && status === "FAIL") {
        process.exitCode = 1;
      }
      return;
    }

    default: {
      const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
      const semanticIndex = await loadSemanticIndexForGraph(cli, graph);
      const artifact = await loadOrCreateHistoryArtifactForCli(root, outputDir, graph);
      const intelligence = createIntelligence(graph, { semanticIndex, history: artifact });
      const query = historyQueryFromCli(cli, action);
      const result = executeHistoryQuery(action, query, intelligence, artifact, limit);

      if (flagBoolean(cli, "json")) {
        writeJsonOutput(result);
        return;
      }

      logger.write(formatHistoryQueryResult(action, query, result));
      return;
    }
  }
}

async function benchmarkCommand(cli: ParsedCli): Promise<void> {
  if (cli.positional[0] === "semantic") {
    await runSemanticEvaluationScript([
      ...cli.positional.slice(1),
      "--benchmark",
      ...semanticEvaluationFlags(cli),
    ]);
    return;
  }

  if (cli.positional[0] === "performance") {
    await runValidationLabScript([
      "benchmark",
      "performance",
      ...forwardedFlags(cli, ["json", "refresh", "determinism", "no-determinism"]),
    ]);
    return;
  }

  const root = rootFromCli(cli);
  const runs = Number(flagString(cli, "runs", "3"));
  const durations: number[] = [];

  for (let index = 0; index < runs; index += 1) {
    const graph = await buildSoftwareGraph({ root, passes: await compilerPasses() });
    durations.push(graph.metadata.durationMs ?? 0);
  }

  const total = durations.reduce((sum, duration) => sum + duration, 0);
  const average = durations.length > 0 ? total / durations.length : 0;
  logger.info(`Runs: ${runs}`);
  logger.success(`Average: ${average.toFixed(2)}ms`);
  logger.info(`Durations: ${durations.map((duration) => `${duration.toFixed(2)}ms`).join(", ")}`);
}

async function validateCommand(cli: ParsedCli): Promise<void> {
  await runValidationLabScript([
    "validate",
    cli.positional[0] ?? "all",
    ...forwardedFlags(cli, ["json", "ci", "refresh", "clone", "install", "determinism", "no-determinism"]),
  ]);
}

async function evaluateCommand(cli: ParsedCli): Promise<void> {
  await runSemanticEvaluationScript([
    ...cli.positional,
    ...semanticEvaluationFlags(cli),
  ]);
}

async function leaderboardCommand(cli: ParsedCli): Promise<void> {
  await runSemanticEvaluationScript([
    "--leaderboard-only",
    ...semanticEvaluationFlags(cli),
  ]);
}

function semanticEvaluationFlags(cli: ParsedCli): string[] {
  return forwardedFlags(cli, ["json", "ci", "refresh"]);
}

function forwardedFlags(cli: ParsedCli, names: readonly string[]): string[] {
  const flags: string[] = [];

  for (const name of names) {
    const value = cli.flags.get(name);
    if (value === true) {
      flags.push(`--${name}`);
    } else if (typeof value === "string") {
      flags.push(`--${name}`, value);
    }
  }

  return flags;
}

async function runValidationLabScript(args: readonly string[]): Promise<void> {
  await runProjectScript(join("validation", "tools", "run-validation-lab.mjs"), args);
}

async function runSemanticEvaluationScript(args: readonly string[]): Promise<void> {
  await runProjectScript(join("validation", "semantic", "evaluators", "run-semantic-evaluation.mjs"), args);
}

async function runProjectScript(relativePath: string, args: readonly string[]): Promise<void> {
  const script = await findProjectFile(relativePath);
  const packageJson = await findProjectFile("package.json");
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: dirname(packageJson),
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }

  if (result.signal) {
    throw new Error(`${relativePath} terminated by ${result.signal}.`);
  }

  process.exitCode = result.status ?? 1;
}

async function findProjectFile(relativePath: string): Promise<string> {
  let directory = resolve(process.cwd());

  while (true) {
    const candidate = join(directory, relativePath);
    try {
      await access(candidate);
      return candidate;
    } catch {
      const parent = dirname(directory);
      if (parent === directory) {
        throw new OntolyCliError({
          code: "ONTOLY2001",
          message: `Could not find ${relativePath}.`,
          suggestion: "Run this command from the Ontoly repository root.",
          docs: "docs/validation-lab.md",
        });
      }
      directory = parent;
    }
  }
}

async function prepareRepository(cli: ParsedCli): Promise<PreparedRepository> {
  const remote = remoteFromCli(cli);

  if (!remote) {
    const root = await rootFromCliOrPrompt(cli);
    return {
      root,
      outputRoot: root,
      source: { kind: "local" },
      cleanup: async () => {},
    };
  }

  if (cli.flags.has("root") || cli.positional.length > 0) {
    throw new OntolyCliError({
      code: "ONTOLY5002",
      message: "--remote cannot be combined with a local repository root.",
      suggestion: "Use `ontoly build --remote <git_repo>` or remove --remote and pass a local path.",
      docs: "docs/cli.md#remote-repositories",
    });
  }

  const checkout = await cloneRemoteRepository(remote, cli);

  return {
    root: checkout.checkoutRoot,
    outputRoot: process.cwd(),
    source: {
      kind: "remote",
      remote,
      checkoutRoot: checkout.checkoutRoot,
    },
    cleanup: async () => {
      await rm(checkout.tempRoot, { recursive: true, force: true });
    },
  };
}

function remoteFromCli(cli: ParsedCli): string | undefined {
  const value = cli.flags.get("remote");

  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string" || value.trim() === "") {
    throw new OntolyCliError({
      code: "ONTOLY5001",
      message: "--remote requires a git repository URL or path.",
      suggestion: "Run `ontoly build --remote https://github.com/owner/repo.git`.",
      docs: "docs/cli.md#remote-repositories",
    });
  }

  return value.trim();
}

async function cloneRemoteRepository(
  remote: string,
  cli: ParsedCli,
): Promise<{ readonly tempRoot: string; readonly checkoutRoot: string }> {
  const tempRoot = await mkdtemp(join(tmpdir(), "ontoly-remote-"));
  const checkoutRoot = join(tempRoot, "repo");

  if (!flagBoolean(cli, "json")) {
    logger.info(`Cloning remote repository: ${remote}`);
  }

  const result = spawnSync("git", ["clone", "--depth", "1", "--", remote, checkoutRoot], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.error || result.status !== 0) {
    await rm(tempRoot, { recursive: true, force: true });
    throw new OntolyCliError({
      code: "ONTOLY5003",
      message: `Could not clone remote repository: ${remote}`,
      suggestion: "Check that the git URL is reachable and that your local git credentials can access it.",
      docs: "docs/cli.md#remote-repositories",
      cause: result.error ?? result.stderr,
    });
  }

  return { tempRoot, checkoutRoot };
}

function outputDirectoryForRepository(repository: RepositoryLocation, outputDir: string): string {
  if (repository.source.kind === "local" || isAbsolute(outputDir)) {
    return outputDir;
  }

  return resolve(repository.outputRoot, outputDir);
}

function graphForRepositorySource(graph: SoftwareGraph, source: RepositorySource): SoftwareGraph {
  if (source.kind === "local") {
    return graph;
  }

  return createSoftwareGraph({
    repository: {
      ...graph.repository,
      root: source.remote,
    },
    nodes: graph.nodes.map((node) => normalizeRemoteCheckoutValue(node, source) as SoftwareGraphNode),
    edges: graph.edges.map((edge) => normalizeRemoteCheckoutValue(edge, source) as SoftwareGraphEdge),
    diagnostics: graph.diagnostics.map((diagnostic) =>
      normalizeRemoteCheckoutValue(diagnostic, source) as SoftwareGraphDiagnostic
    ),
    fileCount: graph.metadata.fileCount,
    parserVersions: graph.metadata.parserVersions,
    durationMs: graph.metadata.durationMs,
  });
}

function semanticModelForRepositorySource(
  project: TypeScriptProject,
  source: RepositorySource,
): TypeScriptProject {
  if (source.kind === "local") {
    return project;
  }

  const checkoutNormalized = normalizeRemoteCheckoutValue(project, source) as TypeScriptProject;
  const normalized: TypeScriptProject = {
    ...checkoutNormalized,
    root: source.remote,
    files: checkoutNormalized.files.map((file) => ({
      ...file,
      absoluteFile: remoteFileUrl(source.remote, file.file),
    })),
    sourceFiles: checkoutNormalized.sourceFiles.map((file) => ({
      ...file,
      absoluteFile: remoteFileUrl(source.remote, file.file),
    })),
    metadata: {
      ...checkoutNormalized.metadata,
      deterministicHash: "",
    },
  };

  return {
    ...normalized,
    metadata: {
      ...normalized.metadata,
      deterministicHash: stableHash(stableStringify({ ...normalized, metadata: undefined })),
    },
  };
}

function remoteFileUrl(remote: string, file: string): string {
  return `${remote.replace(/\/+$/, "")}/${file.replace(/^\/+/, "")}`;
}

function normalizeRemoteCheckoutValue(value: unknown, source: Extract<RepositorySource, { readonly kind: "remote" }>): unknown {
  if (typeof value === "string") {
    return replaceCheckoutRoot(value, source);
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalizeRemoteCheckoutValue(item, source));
  }

  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, normalizeRemoteCheckoutValue(entry, source)]),
    );
  }

  return value;
}

async function rootFromCliOrPrompt(cli: ParsedCli): Promise<string> {
  if (!shouldPromptForRepositoryRoot(cli)) {
    return rootFromCli(cli);
  }

  const answer = await promptText("Folder to index", ".");
  const root = resolveUserPath(answer);
  await assertIndexableDirectory(root);
  return root;
}

function shouldPromptForRepositoryRoot(
  cli: ParsedCli,
  env: PromptEnvironment = {
    stdinIsTTY: process.stdin.isTTY,
    stdoutIsTTY: process.stdout.isTTY,
  },
): boolean {
  return (
    (cli.command === "build" || cli.command === "output" || cli.command === "compile") &&
    !cli.flags.has("remote") &&
    !cli.flags.has("root") &&
    cli.positional.length === 0 &&
    !flagBoolean(cli, "json") &&
    !flagBoolean(cli, "log-json") &&
    !flagBoolean(cli, "ci") &&
    !flagBoolean(cli, "yes") &&
    !flagBoolean(cli, "no-prompt") &&
    env.stdinIsTTY === true &&
    env.stdoutIsTTY === true
  );
}

async function promptText(label: string, fallback: string): Promise<string> {
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await readline.question(`${label} [${fallback}]: `);
    return answer.trim() || fallback;
  } finally {
    readline.close();
  }
}

function resolveUserPath(input: string): string {
  if (input === "~") {
    return homedir();
  }

  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return resolve(homedir(), input.slice(2));
  }

  return resolve(input);
}

async function assertIndexableDirectory(root: string): Promise<void> {
  try {
    const result = await stat(root);

    if (result.isDirectory()) {
      return;
    }

    throw new OntolyCliError({
      code: "ONTOLY5003",
      message: `Folder to index is not a directory: ${root}`,
      suggestion:
        "Choose a repository directory, pass it as `ontoly build <path>`, or run with `--no-prompt` to use the current directory.",
      docs: "docs/cli.md#interactive-folder-selection",
    });
  } catch (error) {
    if (error instanceof OntolyCliError) {
      throw error;
    }

    throw new OntolyCliError({
      code: "ONTOLY5003",
      message: `Folder to index does not exist: ${root}`,
      suggestion: "Choose an existing repository directory or pass it explicitly as `ontoly build <path>`.",
      docs: "docs/cli.md#interactive-folder-selection",
      cause: error,
    });
  }
}

function replaceCheckoutRoot(value: string, source: Extract<RepositorySource, { readonly kind: "remote" }>): string {
  const checkoutRoot = source.checkoutRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedValue = value.replace(/\\/g, "/");

  if (!normalizedValue.includes(checkoutRoot)) {
    return value;
  }

  return normalizedValue.split(checkoutRoot).join(source.remote.replace(/\/+$/, ""));
}

function sourceSummary(source: RepositorySource): JsonObject {
  if (source.kind === "local") {
    return { kind: "local" };
  }

  return {
    kind: "remote",
    remote: source.remote,
  };
}

/**
 * The directory a command reads build artifacts from: `--output` when given, else the one holding the newest
 * Software Graph (`ontoly-output` after `ontoly build`, `.ontoly` after `ontoly analyze`), else `.ontoly`. A command
 * that writes its own artifacts to `--output` reads from there only when it holds a graph.
 */
export async function artifactDirectoryForCli(cli: ParsedCli, root: string): Promise<string> {
  const explicit = flagString(cli, "output", "");
  if (!explicit) {
    return (await findGraphArtifactDirectory(resolve(root))) ?? ".ontoly";
  }
  if (!ARTIFACT_WRITING_COMMANDS.has(cli.command) || (await hasGraph(root, explicit))) {
    return explicit;
  }
  return (await findGraphArtifactDirectory(resolve(root))) ?? explicit;
}

async function hasGraph(root: string, directory: string): Promise<boolean> {
  return (await readGraphModifiedTime(getGraphArtifactPaths({ root: resolve(root), directory }))) !== undefined;
}

/** The graph `ontoly build` wrote. Fails when there is none: building one can take minutes, so only the user starts it. */
async function loadPersistedGraph(
  cli: ParsedCli,
  options: { readonly positionalRoot?: boolean | undefined } = {},
): Promise<SoftwareGraph> {
  const root = rootFromCli(cli, { positional: options.positionalRoot ?? true });
  const directory = await artifactDirectoryForCli(cli, root);

  if (!(await hasGraph(root, directory))) {
    throw new OntolyCliError({
      code: "ONTOLY2002",
      message: `No Software Graph found in ${resolve(root)}.`,
      suggestion: `Run ${buildCommandFor(cli, root)} first, then run this command again.`,
      docs: "docs/troubleshooting.md",
    });
  }

  try {
    const graph: unknown = await loadGraph({ root, directory });
    if (!isSoftwareGraph(graph)) {
      throw new Error("The file does not hold a Software Graph.");
    }
    return graph;
  } catch (error) {
    throw new OntolyCliError({
      code: "ONTOLY2003",
      message: `The Software Graph in ${resolve(root, directory)} could not be read.`,
      suggestion: `Run ${buildCommandFor(cli, root)} to replace it.`,
      docs: "docs/troubleshooting.md",
      cause: error,
    });
  }
}

function isSoftwareGraph(value: unknown): value is SoftwareGraph {
  return isJsonObject(value)
    && isJsonObject(value.repository)
    && isJsonObject(value.metadata)
    && isJsonObject(value.indexes)
    && Array.isArray(value.nodes)
    && Array.isArray(value.edges)
    && Array.isArray(value.diagnostics);
}

function buildCommandFor(cli: ParsedCli, root: string): string {
  const output = flagString(cli, "output", "");
  const isReadFromOutput = output !== "" && !ARTIFACT_WRITING_COMMANDS.has(cli.command);
  const target = resolve(root) === process.cwd() ? "." : root;
  return `ontoly build ${quoteForShell(target)}${isReadFromOutput ? ` --output ${quoteForShell(output)}` : ""}`;
}

function quoteForShell(argument: string): string {
  if (/^[\w@%+=:,./-]+$/.test(argument)) {
    return argument;
  }
  return process.platform === "win32" ? `"${argument}"` : `'${argument.replaceAll("'", "'\\''")}'`;
}

/** For `ontoly mcp` only, which is documented to build a graph at start when none was saved. */
async function loadOrBuildGraph(cli: ParsedCli): Promise<SoftwareGraph> {
  try {
    return await loadPersistedGraph(cli);
  } catch {
    const root = rootFromCli(cli);
    logger.warning(`No usable Software Graph in ${resolve(root)}; building one in memory. Run ${buildCommandFor(cli, root)} to keep one.`);
    return buildSoftwareGraph({ root, passes: await compilerPasses() });
  }
}

/** The graph for a read command, checked against the work tree while it loads. */
async function loadGraphForReading(
  cli: ParsedCli,
  options: { readonly positionalRoot?: boolean | undefined } = {},
): Promise<{ readonly graph: SoftwareGraph; readonly freshness: GraphFreshness | undefined }> {
  const root = rootFromCli(cli, { positional: options.positionalRoot ?? true });
  const [graph, freshness] = await Promise.all([loadPersistedGraph(cli, options), checkGraphFreshnessForCli(cli, root)]);
  return { graph, freshness };
}

/** Warns on stderr when the persisted graph is stale or in another format. Undefined when there is no graph. */
async function checkGraphFreshnessForCli(cli: ParsedCli, root: string): Promise<GraphFreshness | undefined> {
  const directory = await artifactDirectoryForCli(cli, root);
  const freshness = await checkGraphFreshness(root, directory);
  const problem = freshness && describeGraphFreshness(freshness, directory);
  if (problem) {
    logger.warning(problem);
  }
  return freshness;
}

function writeJsonOutput(output: unknown, freshness?: GraphFreshness): void {
  logger.write(JSON.stringify(attachOutputMetadata(output, freshness), null, 2));
}

// Arrays stay bare: wrapping them would break their consumers.
function attachOutputMetadata(output: unknown, freshness: GraphFreshness | undefined): unknown {
  if (!isJsonObject(output)) {
    return output;
  }

  return {
    ...output,
    ...(freshness && { graphFreshness: freshness }),
    ontolyVersion: cliVersion(),
    schemaVersion: JSON_OUTPUT_SCHEMA_VERSION,
  };
}

async function loadSemanticIndexForCli(cli: ParsedCli, graph: SoftwareGraph): Promise<SemanticIndex> {
  const root = rootFromCli(cli, { positional: false });
  const outputDir = await artifactDirectoryForCli(cli, root);
  try {
    // Validated against the graph, or rebuilt from it.
    return await loadOrCreateSemanticIndex({ root: resolve(root), directory: outputDir }, graph);
  } catch {
    return createSemanticIndex(graph);
  }
}

/** An engine to run one capability: the semantic index is loaded only when that capability reads it. */
async function createCapabilityEngineForCli(
  cli: ParsedCli,
  graph: SoftwareGraph,
  capability: CapabilityName,
  input: JsonObject,
): Promise<CapabilityEngine> {
  const query = createQueryEngine(graph);
  if (needsSemanticIndex(capability, query, input)) {
    await loadSemanticIndexForCli(cli, graph);
  }
  const history = await loadHistoryArtifactNearGraph(cli, rootFromCli(cli, { positional: false }));
  const context: CapabilityContext = {
    graph,
    query,
    history,
    // The loaded index when there is one: createSemanticIndex returns the one remembered for the graph.
    get semanticIndex() {
      return createSemanticIndex(graph);
    },
  };
  const registry = createCapabilityRegistry(context, defaultCapabilities());
  return {
    registry,
    execute: registry.execute,
  };
}

async function writeSemanticModelArtifact(rootInput: string, outputDir: string): Promise<TypeScriptProject> {
  const root = resolve(rootInput);
  const directory = join(root, outputDir);
  const { analyzeTypeScriptProject, normalizeTypeScriptProject } = await typeScriptSemantics();
  const project = analyzeTypeScriptProject({ root });
  await mkdir(directory, { recursive: true });
  await writeFile(semanticModelPath(root, outputDir), `${JSON.stringify(normalizeTypeScriptProject(project))}\n`, "utf8");
  return project;
}

async function loadOrAnalyzeSemanticModel(rootInput: string, outputDir: string): Promise<TypeScriptProject> {
  const root = resolve(rootInput);
  const path = semanticModelPath(root, outputDir);

  const { deserializeTypeScriptProject } = await typeScriptSemantics();
  try {
    return deserializeTypeScriptProject(await readFile(path, "utf8"));
  } catch {
    return writeSemanticModelArtifact(root, outputDir);
  }
}

// The TypeScript compiler takes ~170 ms and ~75 MB to load. Only commands that build a graph or analyze sources
// need it, so they load it on demand, and queries, search and MCP start without it.
async function compilerPasses(): Promise<CompilerPass[]> {
  const { defaultCompilerPasses } = await import("./passes");
  return defaultCompilerPasses();
}

function typeScriptSemantics(): Promise<typeof import("@0xsarwagya/ontoly-typescript")> {
  return import("@0xsarwagya/ontoly-typescript");
}

function semanticModelPath(rootInput: string, outputDir: string): string {
  return join(resolve(rootInput), outputDir, "semantic-model.json");
}

function semanticModelSummary(project: TypeScriptProject): JsonObject {
  return {
    version: project.version,
    files: project.files.length,
    symbols: project.symbols.length,
    classes: project.classes.length,
    interfaces: project.interfaces.length,
    functions: project.functions.length,
    methods: project.methods.length,
    imports: project.imports.length,
    exports: project.exports.length,
    calls: project.calls.length,
    decorators: project.decorators.length,
    types: project.types.length,
    constructors: project.constructors.length,
    diagnostics: project.diagnostics.length,
    hash: project.metadata.deterministicHash,
  };
}

async function writeCoverageArtifacts(
  rootInput: string,
  outputDir: string,
  report: SemanticCoverageReport,
): Promise<void> {
  const directory = join(resolve(rootInput), outputDir);
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, "coverage.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8"),
    writeFile(join(directory, "quality.json"), `${JSON.stringify({
      repository: report.repository,
      graphHash: report.graphHash,
      summary: report.summary,
      diagnostics: report.diagnostics,
      relationshipDistribution: report.relationshipDistribution,
      confidenceHistogram: report.confidenceHistogram,
    }, null, 2)}\n`, "utf8"),
  ]);
}

function shouldWriteOutputBundle(cli: ParsedCli, outputDir: string): boolean {
  return flagBoolean(cli, "bundle") || isOntolyOutputDirectory(outputDir);
}

const TYPESCRIPT_SEMANTIC_MODEL_PRODUCT = "typescript-semantic-model";

function compilerCacheDirectory(repository: RepositoryLocation): string {
  return join(repository.outputRoot, ".ontoly", "cache", "compiler");
}

interface SharedBundleFiles {
  readonly graph?: string | undefined;
  readonly semanticModel?: string | undefined;
}

/** The compiler cache's copies of bundle files, which the bundle links to when the bytes match. */
function findSharedBundleFiles(repository: RepositoryLocation, isCompilerCacheEnabled: boolean): SharedBundleFiles {
  if (!isCompilerCacheEnabled) {
    return {};
  }
  const cache = { root: repository.outputRoot, directory: compilerCacheDirectory(repository) };
  return {
    graph: getGraphArtifactPaths(cache).graph,
    semanticModel: getCompilerProductPath(cache, TYPESCRIPT_SEMANTIC_MODEL_PRODUCT),
  };
}

function isOntolyOutputDirectory(path: string): boolean {
  return path.replace(/\\/g, "/").split("/").pop() === "ontoly-output";
}

async function writeOutputBundle(input: {
  readonly outputRoot: string;
  readonly outputDir: string;
  readonly graph: SoftwareGraph;
  readonly semanticModel?: TypeScriptProject | undefined;
  readonly sourceSnapshot?: SourceSnapshot | undefined;
  readonly sharedFiles: SharedBundleFiles;
  readonly cli: ParsedCli;
  readonly source: RepositorySource;
}): Promise<OntolyOutputBundle> {
  return createOntolyOutputBundle({
    root: input.outputRoot,
    directory: input.outputDir,
    graph: input.graph,
    semanticModel: flagBoolean(input.cli, "no-semantic") ? undefined : input.semanticModel,
    sourceSnapshot: input.sourceSnapshot,
    sharedGraphPath: input.sharedFiles.graph,
    sharedSemanticModelPath: input.sharedFiles.semanticModel,
    source: sourceSummary(input.source) as { readonly kind: "local" | "remote"; readonly remote?: string | undefined },
    includeHtml: !flagBoolean(input.cli, "no-html"),
    maxHtmlNodes: flagNumber(input.cli, "max-nodes", 2500),
    maxHtmlEdges: flagNumber(input.cli, "max-edges", 5000),
  });
}

function semanticModelFromCompilerProducts(
  products: ReadonlyMap<string, unknown>,
  source: RepositorySource,
): TypeScriptProject | undefined {
  const product = products.get(TYPESCRIPT_SEMANTIC_MODEL_PRODUCT);
  if (!isTypeScriptProject(product)) {
    return undefined;
  }
  return semanticModelForRepositorySource(product, source);
}

function isTypeScriptProject(value: unknown): value is TypeScriptProject {
  return typeof value === "object"
    && value !== null
    && "version" in value
    && "files" in value
    && Array.isArray((value as { readonly files?: unknown }).files)
    && "symbols" in value
    && Array.isArray((value as { readonly symbols?: unknown }).symbols);
}


interface BoundedEvidencePack {
  readonly version: "1.0.0";
  readonly query: string;
  readonly answer: string;
  readonly graphFacts: JsonObject;
  readonly topNodes: readonly JsonObject[];
  readonly topEdges: readonly JsonObject[];
  readonly relevantFiles: readonly string[];
  readonly evidence: readonly JsonObject[];
  readonly relationships: JsonObject;
  readonly confidence: JsonObject;
  readonly diagnostics: readonly JsonObject[];
  readonly suggestedCommands: readonly string[];
  readonly stableIds: readonly string[];
  readonly filesToInspect: readonly string[];
  readonly provenance: JsonObject;
}

function createBoundedEvidencePack(
  graph: SoftwareGraph,
  semanticIndex: SemanticIndex,
  queryInput: string,
): BoundedEvidencePack {
  const query = queryInput.trim() || graph.repository.name;
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const edgeById = new Map(graph.edges.map((edge) => [edge.id, edge] as const));
  const semantic = findFeature(semanticIndex, query, { limit: EVIDENCE_PACK_SEED_LIMIT });
  const semanticScores = new Map(semantic.candidates.map((candidate) => [candidate.nodeId, candidate.score] as const));
  const seedNodes = uniqueEvidenceNodes([
    ...semantic.candidates.map((candidate) => nodeById.get(candidate.nodeId)).filter(isSoftwareGraphNode),
    ...lexicalEvidenceNodes(graph, query, EVIDENCE_PACK_SEED_LIMIT),
  ]);
  const fallbackSeeds = seedNodes.length > 0 ? seedNodes : repositoryOverviewEvidenceNodes(graph);
  const seedIds = new Set(fallbackSeeds.map((node) => node.id));
  const seedEdges = collectEvidenceEdges(graph, edgeById, fallbackSeeds, EVIDENCE_PACK_PER_NODE_EDGE_LIMIT);
  const neighborNodes = uniqueEvidenceNodes(seedEdges
    .flatMap((edge) => [nodeById.get(edge.from), nodeById.get(edge.to)])
    .filter(isSoftwareGraphNode));
  const rankedNodes = rankBoundedEvidenceNodes(graph, uniqueEvidenceNodes([...fallbackSeeds, ...neighborNodes]), seedIds, query, semanticScores);
  const topNodes = clusterEvidenceNodes(rankedNodes, graph.repository.testPaths).slice(0, EVIDENCE_PACK_NODE_LIMIT);
  const topNodeIds = new Set(topNodes.map((node) => node.id));
  const topEdges = rankBoundedEvidenceEdges(
    uniqueEvidenceEdges([
      ...seedEdges,
      ...collectEvidenceEdges(graph, edgeById, topNodes, EVIDENCE_PACK_PER_NODE_EDGE_LIMIT),
    ]),
    topNodeIds,
    seedIds,
  ).slice(0, EVIDENCE_PACK_EDGE_LIMIT);
  const files = evidencePackFilesFromGraph(topNodes, topEdges);
  const diagnostics = [
    ...(fallbackSeeds.length === 0 ? [evidenceDiagnostic("ENHANCER_LOW_EVIDENCE", "warning", `No graph evidence matched "${query}".`)] : []),
    ...(rankedNodes.length > EVIDENCE_PACK_NODE_LIMIT || topEdges.length >= EVIDENCE_PACK_EDGE_LIMIT
      ? [evidenceDiagnostic("ENHANCER_EVIDENCE_BOUNDED", "warning", "Evidence pack was capped to 20 nodes, 50 edges, and 10 files.")]
      : []),
  ];
  const nodeEvidence = topNodes.map((node) =>
    boundedNodeEvidenceItem(graph, node, topEdges, seedIds, semanticScores, query),
  );
  const edgeEvidence = topEdges.map((edge) =>
    boundedEdgeEvidenceItem(edge, nodeById, topNodeIds, seedIds, query),
  );
  const evidence = [...nodeEvidence, ...edgeEvidence];
  const confidence = evidenceConfidence(evidence, diagnostics);

  return {
    version: "1.0.0",
    query,
    answer: topNodes.length > 0
      ? `Ontoly found ${topNodes.length} stable node(s), ${topEdges.length} relationship(s), and ${files.length} file(s) relevant to "${query}".`
      : `Ontoly could not find deterministic graph evidence for "${query}".`,
    graphFacts: {
      repository: graph.repository.name,
      graphHash: graph.metadata.deterministicHash,
      graphVersion: graph.version,
      nodeCount: graph.metadata.nodeCount,
      edgeCount: graph.metadata.edgeCount,
      evidenceLimits: {
        nodes: EVIDENCE_PACK_NODE_LIMIT,
        edges: EVIDENCE_PACK_EDGE_LIMIT,
        files: EVIDENCE_PACK_FILE_LIMIT,
      },
    },
    topNodes: topNodes.map((node) => ({
      ...serializeNode(node),
      confidence: boundedNodeConfidence(node, seedIds, semanticScores),
      whySelected: whyNodeSelected(node, seedIds, semanticScores, query),
    })),
    topEdges: topEdges.map((edge) => serializeEvidenceEdge(edge)),
    relevantFiles: files,
    evidence,
    relationships: {
      counts: countEvidenceEdges(topEdges),
      total: topEdges.length,
      nodeRelationships: Object.fromEntries(topNodes.map((node) => [node.id, relationshipsForEvidenceNode(graph, node, topEdges)])),
    },
    confidence,
    diagnostics,
    suggestedCommands: nextEvidenceCommands(query, topNodes[0]),
    stableIds: topNodes.map((node) => node.id),
    filesToInspect: files,
    provenance: {
      source: "SoftwareGraph",
      graphHash: graph.metadata.deterministicHash,
      generatedAt: graph.metadata.generatedAt,
      bounded: true,
    },
  };
}

function defaultCliEnhancers(): readonly Enhancer[] {
  return [
    defineEnhancer({
      id: "semantic-index",
      name: "Semantic Index",
      description: "Generate the deterministic Semantic Index artifact from the Software Graph.",
      version: "1.0.0",
      produces: [ARTIFACT_DESCRIPTORS.SemanticIndex],
      supportsIncremental: true,
      run: (context) => {
        const graphArtifact = context.artifacts.require("SoftwareGraph");
        const semanticIndex = createSemanticIndex(context.graph);
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.SemanticIndex,
              data: semanticIndex as unknown as JsonValue,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "semantic-index",
              enhancerVersion: "1.0.0",
              dependencies: [graphArtifact],
            }),
          ],
          statistics: {
            entries: semanticIndex.entries.length,
            aliases: semanticIndex.metadata.statistics.aliases,
            vocabulary: semanticIndex.vocabulary.length,
          },
        };
      },
    }),
    defineEnhancer({
      id: "capability-catalog",
      name: "Capability Catalog",
      description: "Expose the current deterministic capability catalog as an artifact.",
      version: "1.0.0",
      requires: [artifactRequirement("SoftwareGraph"), artifactRequirement("SemanticIndex", { optional: true })],
      produces: [ARTIFACT_DESCRIPTORS.CapabilityCatalog],
      supportsIncremental: true,
      run: (context) => {
        const graphArtifact = context.artifacts.require("SoftwareGraph");
        const engine = createCapabilityEngine(context.graph);
        const capabilities = engine.registry.capabilities().map((capability) => ({
          name: capability.name,
          version: capability.version,
          description: capability.description,
          inputSchema: capability.inputSchema,
        }));
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.CapabilityCatalog,
              data: {
                repository: context.graph.repository.name,
                graphHash: context.graph.metadata.deterministicHash,
                capabilities,
              },
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "capability-catalog",
              enhancerVersion: "1.0.0",
              dependencies: [
                graphArtifact,
                ...optionalArtifact(context.artifacts.get("SemanticIndex")),
              ],
            }),
          ],
          statistics: { capabilities: capabilities.length },
        };
      },
    }),
    defineEnhancer({
      id: "evidence-pack",
      name: "Evidence Pack",
      description: "Generate a compact deterministic evidence pack artifact for agent workflows.",
      version: "1.0.0",
      requires: [artifactRequirement("SoftwareGraph"), artifactRequirement("SemanticIndex", { optional: true })],
      produces: [ARTIFACT_DESCRIPTORS.EvidencePack],
      supportsIncremental: true,
      run: (context) => {
        const graphArtifact = context.artifacts.require("SoftwareGraph");
        const query = typeof context.configuration.evidenceQuery === "string"
          ? context.configuration.evidenceQuery
          : context.graph.repository.name;
        const pack = createBoundedEvidencePack(context.graph, context.semanticIndex ?? createSemanticIndex(context.graph), query);

        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.EvidencePack,
              data: pack as unknown as JsonValue,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "evidence-pack",
              enhancerVersion: "1.0.0",
              dependencies: [
                graphArtifact,
                ...optionalArtifact(context.artifacts.get("SemanticIndex")),
              ],
            }),
          ],
          statistics: {
            query,
            nodes: pack.topNodes.length,
            edges: pack.topEdges.length,
            files: pack.relevantFiles.length,
            ...capabilityArtifactStatistics(pack as unknown as JsonValue),
          },
        };
      },
    }),
    createSemanticsEnhancer(),
    createHistoryEnhancer(),
    defineEnhancer({
      id: "validation-report",
      name: "Validation Report",
      description: "Generate graph-native validation and semantic coverage artifacts.",
      version: "1.0.0",
      produces: [ARTIFACT_DESCRIPTORS.ValidationReport, ARTIFACT_DESCRIPTORS.Coverage],
      supportsIncremental: true,
      run: (context) => {
        const graphArtifact = context.artifacts.require("SoftwareGraph");
        const coverage = analyzeSemanticCoverage(context.graph);
        const errors = context.graph.diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
        const warnings = context.graph.diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length;
        const validation = {
          repository: context.graph.repository.name,
          graphHash: context.graph.metadata.deterministicHash,
          status: errors > 0 ? "FAIL" : "PASS",
          diagnostics: context.graph.diagnostics,
          diagnosticCounts: {
            errors,
            warnings,
            info: context.graph.diagnostics.filter((diagnostic) => diagnostic.severity === "info").length,
          },
          coverage: coverage.summary,
          relationshipDistribution: coverage.relationshipDistribution,
        };

        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.ValidationReport,
              data: validation as unknown as JsonValue,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "validation-report",
              enhancerVersion: "1.0.0",
              dependencies: [graphArtifact],
            }),
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.Coverage,
              data: coverage as unknown as JsonValue,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "validation-report",
              enhancerVersion: "1.0.0",
              dependencies: [graphArtifact],
            }),
          ],
          statistics: {
            diagnostics: context.graph.diagnostics.length,
            errors,
            warnings,
            trust: coverage.summary.trustworthiness,
          },
        };
      },
    }),
    capabilityArtifactEnhancer({
      id: "repository-summary",
      name: "Repository Summary",
      description: "Generate a repository-wide deterministic summary artifact.",
      capability: "RepositorySummary",
      descriptor: ARTIFACT_DESCRIPTORS.RepositorySummary,
    }),
    capabilityArtifactEnhancer({
      id: "health-report",
      name: "Health Report",
      description: "Generate a repository health artifact from graph diagnostics and topology.",
      capability: "RepositoryHealth",
      descriptor: ARTIFACT_DESCRIPTORS.HealthReport,
    }),
    capabilityArtifactEnhancer({
      id: "risk-report",
      name: "Risk Report",
      description: "Generate a repository risk artifact from graph evidence.",
      capability: "RiskAnalysis",
      descriptor: ARTIFACT_DESCRIPTORS.RiskReport,
    }),
    capabilityArtifactEnhancer({
      id: "dead-code-report",
      name: "Dead Code Report",
      description: "Generate a potential dead-code artifact from graph usage evidence.",
      capability: "DeadCode",
      descriptor: ARTIFACT_DESCRIPTORS.DeadCodeReport,
    }),
    defineEnhancer({
      id: "architecture-report",
      name: "Architecture Report",
      description: "Generate the existing architecture report as a versioned enhancer artifact.",
      version: "1.0.0",
      produces: [ARTIFACT_DESCRIPTORS.ArchitectureReport],
      supportsIncremental: true,
      run: (context) => {
        const query = createQueryEngine(context.graph);
        const report = createReport(query, "architecture");
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.ArchitectureReport,
              data: report as JsonValue,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "architecture-report",
              enhancerVersion: "1.0.0",
              dependencies: [context.artifacts.require("SoftwareGraph")],
            }),
          ],
          statistics: {
            packages: Array.isArray(report.packages) ? report.packages.length : 0,
            services: Array.isArray(report.services) ? report.services.length : 0,
            routes: Array.isArray(report.routes) ? report.routes.length : 0,
          },
        };
      },
    }),
    defineEnhancer({
      id: "markdown-docs",
      name: "Markdown Docs",
      description: "Render the architecture report as deterministic Markdown documentation.",
      version: "1.0.0",
      requires: [artifactRequirement("SoftwareGraph"), artifactRequirement("ArchitectureReport")],
      produces: [ARTIFACT_DESCRIPTORS.MarkdownDocs],
      supportsIncremental: true,
      run: (context) => {
        const architecture = context.artifacts.require("ArchitectureReport");
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.MarkdownDocs,
              data: formatReport(architecture.data as JsonObject),
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "markdown-docs",
              enhancerVersion: "1.0.0",
              dependencies: [context.artifacts.require("SoftwareGraph"), architecture],
            }),
          ],
          statistics: { bytes: formatReport(architecture.data as JsonObject).length },
        };
      },
    }),
    defineEnhancer({
      id: "mermaid-diagram",
      name: "Mermaid Diagram",
      description: "Render the architecture graph as Mermaid.",
      version: "1.0.0",
      requires: [artifactRequirement("SoftwareGraph"), artifactRequirement("ArchitectureReport", { optional: true })],
      produces: [ARTIFACT_DESCRIPTORS.MermaidDiagram],
      supportsIncremental: true,
      run: (context) => {
        const mermaid = architectureMermaid(createQueryEngine(context.graph));
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.MermaidDiagram,
              data: mermaid,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "mermaid-diagram",
              enhancerVersion: "1.0.0",
              dependencies: [
                context.artifacts.require("SoftwareGraph"),
                ...optionalArtifact(context.artifacts.get("ArchitectureReport")),
              ],
            }),
          ],
          statistics: { bytes: mermaid.length },
        };
      },
    }),
    defineEnhancer({
      id: "html-graph",
      name: "HTML Graph",
      description: "Render the interactive Software Graph Explorer HTML artifact.",
      version: "1.0.0",
      produces: [ARTIFACT_DESCRIPTORS.HtmlGraph],
      supportsIncremental: true,
      run: (context) => {
        const html = createInteractiveHtmlGraph(context.graph, {
          title: `${context.graph.repository.name} Software Graph Explorer`,
        });
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.HtmlGraph,
              data: html,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "html-graph",
              enhancerVersion: "1.0.0",
              dependencies: [context.artifacts.require("SoftwareGraph")],
            }),
          ],
          statistics: { bytes: html.length },
        };
      },
    }),
    defineEnhancer({
      id: "evaluation-summary",
      name: "Evaluation Summary",
      description: "Summarize validation and coverage artifacts for release evaluation gates.",
      version: "1.0.0",
      requires: [
        artifactRequirement("SoftwareGraph"),
        artifactRequirement("ValidationReport"),
        artifactRequirement("Coverage"),
      ],
      produces: [ARTIFACT_DESCRIPTORS.Evaluation],
      supportsIncremental: true,
      run: (context) => {
        const validation = context.artifacts.require("ValidationReport");
        const coverage = context.artifacts.require("Coverage");
        const validationData = validation.data as JsonObject;
        const coverageData = coverage.data as JsonObject;
        const summary = {
          repository: context.graph.repository.name,
          graphHash: context.graph.metadata.deterministicHash,
          validationStatus: validationData.status ?? "UNKNOWN",
          coverageSummary: coverageData.summary ?? {},
          deterministic: true,
        };
        return {
          artifacts: [
            createArtifact({
              descriptor: ARTIFACT_DESCRIPTORS.Evaluation,
              data: summary,
              graphHash: context.graph.metadata.deterministicHash,
              graphGeneratedAt: context.graph.metadata.generatedAt,
              producedBy: "evaluation-summary",
              enhancerVersion: "1.0.0",
              dependencies: [context.artifacts.require("SoftwareGraph"), validation, coverage],
            }),
          ],
          statistics: { status: String(summary.validationStatus) },
        };
      },
    }),
  ];
}

function lexicalEvidenceNodes(graph: SoftwareGraph, query: string, limit: number): readonly SoftwareGraphNode[] {
  const terms = evidenceTerms(query);
  if (terms.length === 0) {
    return [];
  }
  return graph.nodes
    .filter((node) => {
      const haystack = evidenceText(`${node.id} ${node.name} ${node.file ?? ""} ${node.package ?? ""}`);
      return terms.some((term) => haystack.includes(term));
    })
    .sort((left, right) =>
      lexicalEvidenceScore(right, terms) - lexicalEvidenceScore(left, terms) ||
      compareCodeUnits(left.id, right.id),
    )
    .slice(0, limit);
}

function repositoryOverviewEvidenceNodes(graph: SoftwareGraph): readonly SoftwareGraphNode[] {
  const preferred = new Set<SoftwareGraphNode["type"]>([
    "Application",
    "Workspace",
    "Package",
    "Module",
    "Controller",
    "Service",
    "Repository",
    "Route",
  ]);
  return graph.nodes
    .filter((node) => preferred.has(node.type) && isRepositoryLocalEvidenceNode(node))
    .sort((left, right) =>
      evidenceDegree(graph, right.id) - evidenceDegree(graph, left.id) ||
      evidenceTypeWeight(right) - evidenceTypeWeight(left) ||
      compareCodeUnits(left.id, right.id),
    )
    .slice(0, EVIDENCE_PACK_NODE_LIMIT);
}

function collectEvidenceEdges(
  graph: SoftwareGraph,
  edgeById: ReadonlyMap<string, SoftwareGraphEdge>,
  nodes: readonly SoftwareGraphNode[],
  perNodeLimit: number,
): readonly SoftwareGraphEdge[] {
  const edges: SoftwareGraphEdge[] = [];
  for (const node of nodes) {
    const inbound = (graph.indexes.inboundEdgeIdsByNodeId[node.id] ?? [])
      .map((id) => edgeById.get(id))
      .filter(isSoftwareGraphEdge)
      .sort(compareEvidenceEdges)
      .slice(0, perNodeLimit);
    const outbound = (graph.indexes.outboundEdgeIdsByNodeId[node.id] ?? [])
      .map((id) => edgeById.get(id))
      .filter(isSoftwareGraphEdge)
      .sort(compareEvidenceEdges)
      .slice(0, perNodeLimit);
    edges.push(...inbound, ...outbound);
  }
  return uniqueEvidenceEdges(edges);
}

function rankBoundedEvidenceNodes(
  graph: SoftwareGraph,
  nodes: readonly SoftwareGraphNode[],
  seedIds: ReadonlySet<string>,
  query: string,
  semanticScores: ReadonlyMap<string, number>,
): readonly SoftwareGraphNode[] {
  const terms = evidenceTerms(query);
  return [...nodes].sort((left, right) =>
    boundedEvidenceNodeScore(graph, right, terms, seedIds, semanticScores) -
      boundedEvidenceNodeScore(graph, left, terms, seedIds, semanticScores) ||
    compareCodeUnits(left.id, right.id),
  );
}

function boundedEvidenceNodeScore(
  graph: SoftwareGraph,
  node: SoftwareGraphNode,
  terms: readonly string[],
  seedIds: ReadonlySet<string>,
  semanticScores: ReadonlyMap<string, number>,
): number {
  const text = evidenceText(`${node.id} ${node.name} ${node.file ?? ""} ${node.package ?? ""}`);
  const termScore = terms.filter((term) => text.includes(term)).length * 24;
  const semanticScore = Math.min(300, semanticScores.get(node.id) ?? 0);
  const seedScore = seedIds.has(node.id) ? 120 : 0;
  const degreeScore = Math.min(60, evidenceDegree(graph, node.id) * 5);
  const localityScore = isRepositoryLocalEvidenceNode(node) ? 30 : -80;
  const dtoScore = /\bdto\b|dto$|payload|request|response|schema/i.test(`${node.name} ${node.file ?? ""}`) ? 18 : 0;
  const featureScore = /module|controller|service|repository|route/i.test(`${node.type} ${node.name}`) ? 14 : 0;
  const utilityPenalty = /(^|[/.:-])(common|shared|utils?|helpers?|internal)([/.:-]|$)/i.test(`${node.id} ${node.file ?? ""}`) ? 20 : 0;
  return semanticScore + seedScore + evidenceTypeWeight(node) + termScore + degreeScore + localityScore + dtoScore + featureScore - utilityPenalty;
}

function clusterEvidenceNodes(
  nodes: readonly SoftwareGraphNode[],
  testPaths: readonly string[] | undefined,
): readonly SoftwareGraphNode[] {
  const buckets = new Map<string, SoftwareGraphNode[]>();
  for (const node of nodes) {
    const bucket = architectureEvidenceBucket(node, testPaths);
    const current = buckets.get(bucket) ?? [];
    current.push(node);
    buckets.set(bucket, current);
  }
  const orderedBuckets = ["entrypoint", "controller", "service", "data", "model", "configuration", "test", "package", "other"]
    .filter((bucket) => buckets.has(bucket));
  const clustered: SoftwareGraphNode[] = [];
  let index = 0;
  while (clustered.length < nodes.length) {
    let added = false;
    for (const bucket of orderedBuckets) {
      const node = buckets.get(bucket)?.[index];
      if (node) {
        clustered.push(node);
        added = true;
      }
    }
    if (!added) {
      break;
    }
    index += 1;
  }
  return uniqueEvidenceNodes(clustered);
}

function rankBoundedEvidenceEdges(
  edges: readonly SoftwareGraphEdge[],
  nodeIds: ReadonlySet<string>,
  seedIds: ReadonlySet<string>,
): readonly SoftwareGraphEdge[] {
  return [...edges]
    .filter((edge) => nodeIds.has(edge.from) || nodeIds.has(edge.to))
    .sort((left, right) =>
      boundedEvidenceEdgeScore(right, nodeIds, seedIds) - boundedEvidenceEdgeScore(left, nodeIds, seedIds) ||
      compareCodeUnits(left.id, right.id),
    );
}

function boundedEvidenceEdgeScore(
  edge: SoftwareGraphEdge,
  nodeIds: ReadonlySet<string>,
  seedIds: ReadonlySet<string>,
): number {
  const selectedScore = Number(nodeIds.has(edge.from)) * 35 + Number(nodeIds.has(edge.to)) * 35;
  const seedScore = Number(seedIds.has(edge.from)) * 20 + Number(seedIds.has(edge.to)) * 20;
  const typeScore = edge.type === "CONTAINS" ? 14 :
    edge.type === "HANDLES" || edge.type === "CALLS" ? 18 :
      edge.type === "USES" || edge.type === "REFERENCES" || edge.type === "INJECTS" ? 16 :
        edge.type === "READS" || edge.type === "WRITES" ? 15 : 10;
  return selectedScore + seedScore + typeScore + evidenceEdgeConfidence(edge) * 10;
}

function boundedNodeEvidenceItem(
  graph: SoftwareGraph,
  node: SoftwareGraphNode,
  topEdges: readonly SoftwareGraphEdge[],
  seedIds: ReadonlySet<string>,
  semanticScores: ReadonlyMap<string, number>,
  query: string,
): JsonObject {
  return {
    stableId: node.id,
    kind: "node",
    nodeKind: node.type,
    confidence: boundedNodeConfidence(node, seedIds, semanticScores),
    sourceSpan: node.span ? serializeSpan(node.span) : null,
    whySelected: whyNodeSelected(node, seedIds, semanticScores, query),
    relationships: relationshipsForEvidenceNode(graph, node, topEdges),
    nextCommands: [...nextEvidenceCommands(query, node)],
    node: serializeNode(node),
  };
}

function boundedEdgeEvidenceItem(
  edge: SoftwareGraphEdge,
  nodeById: ReadonlyMap<string, SoftwareGraphNode>,
  nodeIds: ReadonlySet<string>,
  seedIds: ReadonlySet<string>,
  query: string,
): JsonObject {
  const from = nodeById.get(edge.from);
  const to = nodeById.get(edge.to);
  return {
    stableId: edge.id,
    kind: "edge",
    relationshipKind: edge.type,
    confidence: round(evidenceEdgeConfidence(edge), 3),
    sourceSpan: edgeSourceSpan(edge, from, to),
    whySelected: whyEdgeSelected(edge, nodeIds, seedIds),
    relationships: {
      type: edge.type,
      from: edge.from,
      to: edge.to,
      connectsSelectedNodes: nodeIds.has(edge.from) && nodeIds.has(edge.to),
    },
    nextCommands: [...nextEdgeEvidenceCommands(query, edge)],
    edge: serializeEvidenceEdge(edge),
  };
}

function relationshipsForEvidenceNode(
  graph: SoftwareGraph,
  node: SoftwareGraphNode,
  topEdges: readonly SoftwareGraphEdge[],
): JsonObject {
  const connected = topEdges.filter((edge) => edge.from === node.id || edge.to === node.id).sort(compareEvidenceEdges);
  return {
    degree: evidenceDegree(graph, node.id),
    incoming: countEvidenceEdges(connected.filter((edge) => edge.to === node.id)),
    outgoing: countEvidenceEdges(connected.filter((edge) => edge.from === node.id)),
    neighborIds: uniqueStrings(connected.map((edge) => edge.from === node.id ? edge.to : edge.from)).slice(0, 12),
    edgeIds: connected.map((edge) => edge.id).slice(0, 12),
  };
}

function evidencePackFilesFromGraph(
  nodes: readonly SoftwareGraphNode[],
  edges: readonly SoftwareGraphEdge[],
): readonly string[] {
  const files = new Set<string>();
  for (const node of nodes) {
    if (node.file) {
      files.add(node.file);
    }
    if (node.span?.file) {
      files.add(node.span.file);
    }
  }
  for (const edge of edges) {
    for (const evidence of edge.evidence ?? []) {
      if (evidence.span?.file) {
        files.add(evidence.span.file);
      }
    }
  }
  return [...files].sort().slice(0, EVIDENCE_PACK_FILE_LIMIT);
}

function serializeEvidenceEdge(edge: SoftwareGraphEdge): JsonObject {
  return {
    ...serializeEdge(edge),
    evidence: edge.evidence?.slice(0, 3).map((item) => ({
      kind: item.kind,
      confidence: item.confidence,
      description: item.description,
      span: item.span ? serializeSpan(item.span) : undefined,
    })),
  };
}

function boundedNodeConfidence(
  node: SoftwareGraphNode,
  seedIds: ReadonlySet<string>,
  semanticScores: ReadonlyMap<string, number>,
): number {
  const semantic = semanticScores.get(node.id) ?? 0;
  const seedBonus = seedIds.has(node.id) ? 0.18 : 0;
  const semanticBonus = Math.min(0.3, semantic / 1_000);
  const localityBonus = isRepositoryLocalEvidenceNode(node) ? 0.08 : -0.12;
  return round(Math.max(0.2, Math.min(0.98, 0.55 + seedBonus + semanticBonus + localityBonus)), 3);
}

function whyNodeSelected(
  node: SoftwareGraphNode,
  seedIds: ReadonlySet<string>,
  semanticScores: ReadonlyMap<string, number>,
  query: string,
): string {
  if (semanticScores.has(node.id)) {
    return `Semantic index matched "${query}" to this ${node.type}.`;
  }
  if (seedIds.has(node.id)) {
    return `Stable lexical seed for "${query}".`;
  }
  return `Relationship expansion connected this ${node.type} to selected evidence.`;
}

function whyEdgeSelected(
  edge: SoftwareGraphEdge,
  nodeIds: ReadonlySet<string>,
  seedIds: ReadonlySet<string>,
): string {
  if (seedIds.has(edge.from) || seedIds.has(edge.to)) {
    return `Relationship ${edge.type} touches a stable seed node.`;
  }
  if (nodeIds.has(edge.from) && nodeIds.has(edge.to)) {
    return `Relationship ${edge.type} connects selected evidence nodes.`;
  }
  return `Relationship ${edge.type} is adjacent to selected evidence.`;
}

function evidenceConfidence(
  evidence: readonly JsonObject[],
  diagnostics: readonly JsonObject[],
): JsonObject {
  if (evidence.length === 0) {
    return {
      score: 0,
      level: "none",
      explanation: "No bounded evidence items were available.",
    };
  }
  const averageConfidence = average(evidence.map((item) => typeof item.confidence === "number" ? item.confidence : 0));
  const warningPenalty = diagnostics.filter((item) => item.severity === "warning").length * 0.05;
  const score = round(Math.max(0, Math.min(1, averageConfidence - warningPenalty)), 3);
  return {
    score,
    level: score >= 0.85 ? "high" : score >= 0.6 ? "medium" : score > 0 ? "low" : "none",
    explanation: `Computed from ${evidence.length} bounded evidence item(s) and ${diagnostics.length} diagnostic(s).`,
  };
}

function nextEvidenceCommands(query: string, node: SoftwareGraphNode | undefined): readonly string[] {
  const escaped = query.replaceAll("\"", "\\\"");
  const commands = [
    `ontoly search "${escaped}"`,
    `ontoly evidence "${escaped}"`,
  ];
  if (node) {
    commands.push(`ontoly inspect ${node.id}`);
    commands.push(`ontoly impact ${node.id} --mode local`);
  }
  return commands;
}

function nextEdgeEvidenceCommands(query: string, edge: SoftwareGraphEdge): readonly string[] {
  const escaped = query.replaceAll("\"", "\\\"");
  return [
    `ontoly evidence "${escaped}"`,
    `ontoly inspect ${edge.from}`,
    `ontoly inspect ${edge.to}`,
  ];
}

function edgeSourceSpan(
  edge: SoftwareGraphEdge,
  from: SoftwareGraphNode | undefined,
  to: SoftwareGraphNode | undefined,
): JsonObject | null {
  const evidenceSpan = edge.evidence?.find((item) => item.span)?.span;
  if (evidenceSpan) {
    return serializeSpan(evidenceSpan);
  }
  if (from?.span) {
    return serializeSpan(from.span);
  }
  if (to?.span) {
    return serializeSpan(to.span);
  }
  return null;
}

function evidenceDiagnostic(
  code: string,
  severity: SoftwareGraphDiagnostic["severity"],
  message: string,
): JsonObject {
  return { code, severity, message };
}

function countEvidenceEdges(edges: readonly SoftwareGraphEdge[]): JsonObject {
  const counts: Record<string, number> = {};
  for (const edge of edges) {
    counts[edge.type] = (counts[edge.type] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => compareCodeUnits(left, right)));
}

function evidenceDegree(graph: SoftwareGraph, nodeId: string): number {
  return (graph.indexes.inboundEdgeIdsByNodeId[nodeId]?.length ?? 0) +
    (graph.indexes.outboundEdgeIdsByNodeId[nodeId]?.length ?? 0);
}

function evidenceTypeWeight(node: SoftwareGraphNode): number {
  switch (node.type) {
    case "Route":
    case "Operation":
      return 72;
    case "Controller":
      return 68;
    case "Service":
    case "Provider":
      return 64;
    case "Repository":
      return 60;
    case "Module":
    case "Package":
      return 54;
    case "Model":
    case "Resource":
    case "Interface":
    case "TypeAlias":
    case "Class":
      return 50;
    case "Configuration":
    case "EnvironmentVariable":
      return 48;
    case "Function":
    case "Method":
      return 42;
    default:
      return 25;
  }
}

function architectureEvidenceBucket(node: SoftwareGraphNode, testPaths: readonly string[] | undefined): string {
  if (node.type === "Route" || node.type === "Operation") {
    return "entrypoint";
  }
  if (node.type === "Controller") {
    return "controller";
  }
  if (node.type === "Service" || node.type === "Provider" || node.type === "Function" || node.type === "Method") {
    return "service";
  }
  if (node.type === "Repository" || node.type === "DatabaseTable") {
    return "data";
  }
  if (node.type === "Model" || node.type === "Resource" || node.type === "Interface" || node.type === "TypeAlias" || node.type === "Class") {
    return "model";
  }
  if (node.type === "Configuration" || node.type === "EnvironmentVariable") {
    return "configuration";
  }
  if (isTestFile(node.file, testPaths)) {
    return "test";
  }
  if (node.type === "Workspace" || node.type === "Application" || node.type === "Package" || node.type === "Module") {
    return "package";
  }
  return "other";
}

function evidenceEdgeConfidence(edge: SoftwareGraphEdge): number {
  const first = edge.evidence?.[0];
  if (!first) {
    return 0.82;
  }
  const kind = first.kind === "syntax" ? 0.98 :
    first.kind === "resolver" ? 0.94 :
      first.kind === "config" ? 0.92 :
        first.kind === "semantic" ? 0.9 : 0.86;
  const confidence = first.confidence === "exact" ? 1 : first.confidence === "inferred" ? 0.84 : 0.6;
  return Math.min(kind, confidence);
}

function lexicalEvidenceScore(node: SoftwareGraphNode, terms: readonly string[]): number {
  const text = evidenceText(`${node.id} ${node.name} ${node.file ?? ""} ${node.package ?? ""}`);
  return terms.filter((term) => text.includes(term)).length * 20 + evidenceTypeWeight(node) + (isRepositoryLocalEvidenceNode(node) ? 25 : -80);
}

function evidenceTerms(value: string): readonly string[] {
  return uniqueStrings(evidenceText(value).split(/\s+/g).filter((term) => term.length > 1));
}

function evidenceText(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .toLowerCase()
    .trim();
}

function isRepositoryLocalEvidenceNode(node: SoftwareGraphNode): boolean {
  return !/node_modules|^dep:|^framework:/i.test(`${node.id} ${node.file ?? ""} ${node.package ?? ""}`);
}

function uniqueEvidenceNodes(nodes: readonly SoftwareGraphNode[]): readonly SoftwareGraphNode[] {
  return [...new Map(nodes.map((node) => [node.id, node] as const)).values()];
}

function uniqueEvidenceEdges(edges: readonly SoftwareGraphEdge[]): readonly SoftwareGraphEdge[] {
  return [...new Map(edges.map((edge) => [edge.id, edge] as const)).values()].sort(compareEvidenceEdges);
}

function isSoftwareGraphNode(value: SoftwareGraphNode | undefined): value is SoftwareGraphNode {
  return Boolean(value);
}

function isSoftwareGraphEdge(value: SoftwareGraphEdge | undefined): value is SoftwareGraphEdge {
  return Boolean(value);
}

function compareEvidenceEdges(left: SoftwareGraphEdge, right: SoftwareGraphEdge): number {
  return compareCodeUnits(`${left.type}:${left.from}:${left.to}:${left.id}`, `${right.type}:${right.from}:${right.to}:${right.id}`);
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
}

function round(value: number, precision = 3): number {
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function capabilityArtifactEnhancer(input: {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly capability: CapabilityName;
  readonly descriptor: (typeof ARTIFACT_DESCRIPTORS)[keyof typeof ARTIFACT_DESCRIPTORS];
}): Enhancer {
  return defineEnhancer({
    id: input.id,
    name: input.name,
    description: input.description,
    version: "1.0.0",
    requires: [artifactRequirement("SoftwareGraph"), artifactRequirement("SemanticIndex", { optional: true })],
    produces: [input.descriptor],
    supportsIncremental: true,
    run: (context) => {
      const result = capabilityResultToJson(createCapabilityEngine(context.graph).execute(input.capability, {}));
      return {
        artifacts: [
          createArtifact({
            descriptor: input.descriptor,
            data: result,
            graphHash: context.graph.metadata.deterministicHash,
            graphGeneratedAt: context.graph.metadata.generatedAt,
            producedBy: input.id,
            enhancerVersion: "1.0.0",
            dependencies: [
              context.artifacts.require("SoftwareGraph"),
              ...optionalArtifact(context.artifacts.get("SemanticIndex")),
            ],
          }),
        ],
        statistics: capabilityArtifactStatistics(result),
      };
    },
  });
}

async function maybeLoadGraphForEnhancerValidation(cli: ParsedCli): Promise<SoftwareGraph | undefined> {
  if (!cli.flags.has("root") && cli.positional.length <= 1 && !flagBoolean(cli, "with-graph")) {
    return undefined;
  }
  const root = enhancerRootFromCli(cli, 1);
  const { graph } = await loadGraphForReading({ ...cli, positional: [root] });
  return graph;
}

async function loadSemanticIndexForGraph(cli: ParsedCli, graph: SoftwareGraph): Promise<SemanticIndex> {
  try {
    return await loadSemanticIndexForCli(cli, graph);
  } catch {
    return createSemanticIndex(graph);
  }
}

function enhancerRootFromCli(cli: ParsedCli, positionalIndex: number): string {
  const explicit = flagString(cli, "root", "");
  if (explicit) {
    return explicit;
  }
  return cli.positional[positionalIndex] ?? ".";
}

function semanticsRootFromCli(cli: ParsedCli, positionalIndex: number): string {
  const explicit = flagString(cli, "root", "");
  if (explicit) {
    return explicit;
  }
  return cli.positional[positionalIndex] ?? ".";
}

function historyRootFromCli(cli: ParsedCli, positionalIndex: number): string {
  const explicit = flagString(cli, "root", "");
  if (explicit) {
    return explicit;
  }
  return positionalIndex >= 0 ? cli.positional[positionalIndex] ?? "." : ".";
}

async function loadSemanticsArtifactForCli(rootInput: string, outputDir: string): Promise<SemanticsArtifact> {
  const path = join(resolve(rootInput), outputDir, "enhancers", "artifacts", "semantics.json");
  try {
    return JSON.parse(await readFile(path, "utf8")) as SemanticsArtifact;
  } catch (error) {
    throw new OntolyCliError({
      code: "ONTOLY5302",
      message: `Could not read semantics artifact at ${path}.`,
      suggestion: "Run ontoly semantics build first.",
      docs: "docs/semantic-intelligence.md",
      cause: error,
    });
  }
}

async function loadHistoryArtifactForCli(rootInput: string, outputDir: string): Promise<HistoryArtifact> {
  const path = join(resolve(rootInput), outputDir, "enhancers", "artifacts", "history.json");
  try {
    return JSON.parse(await readFile(path, "utf8")) as HistoryArtifact;
  } catch (error) {
    throw new OntolyCliError({
      code: "ONTOLY5402",
      message: `Could not read history artifact at ${path}.`,
      suggestion: "Run ontoly history build first.",
      docs: "docs/repository-intelligence.md",
      cause: error,
    });
  }
}

async function loadOrCreateHistoryArtifactForCli(
  rootInput: string,
  outputDir: string,
  graph: SoftwareGraph,
): Promise<HistoryArtifact> {
  try {
    return await loadHistoryArtifactForCli(rootInput, outputDir);
  } catch {
    return createHistoryArtifact(graph, { repositoryRoot: resolve(rootInput) });
  }
}

/** `ontoly history build` writes to `.ontoly`, which is not where `ontoly build` leaves the graph; look in both. */
async function loadHistoryArtifactNearGraph(cli: ParsedCli, root: string): Promise<HistoryArtifact | undefined> {
  const outputDir = await artifactDirectoryForCli(cli, root);
  return (
    (await loadOptionalHistoryArtifactForCli(root, outputDir)) ??
    (outputDir === ".ontoly" ? undefined : await loadOptionalHistoryArtifactForCli(root, ".ontoly"))
  );
}

async function loadOptionalHistoryArtifactForCli(rootInput: string, outputDir: string): Promise<HistoryArtifact | undefined> {
  try {
    return await loadHistoryArtifactForCli(rootInput, outputDir);
  } catch {
    return undefined;
  }
}

function semanticsArtifactSummary(artifact: SemanticsArtifact): JsonObject {
  return {
    version: artifact.version,
    graphHash: artifact.graphHash,
    repository: artifact.repository,
    deterministicHash: artifact.deterministicHash,
    statistics: artifact.statistics,
    semanticGraph: artifact.semanticGraph.statistics,
    topFeatures: artifact.featureOwnership.slice(0, 10).map((feature) => ({
      id: feature.id,
      name: feature.name,
      nodes: feature.ownedNodeIds.length,
      owners: feature.owners.slice(0, 3).map((owner) => owner.name),
      confidence: feature.confidence.overall,
    })) as unknown as JsonValue,
  };
}

function formatSemanticsSummary(summary: JsonObject): string {
  const statistics = summary.statistics as JsonObject | undefined;
  const semanticGraph = summary.semanticGraph as JsonObject | undefined;
  const topFeatures = Array.isArray(summary.topFeatures) ? summary.topFeatures : [];
  return [
    `Semantics ${summary.version}`,
    `Graph hash: ${summary.graphHash}`,
    `Semantics hash: ${summary.deterministicHash}`,
    "",
    `Features: ${statistics?.features ?? 0}`,
    `Domain terms: ${statistics?.domainTerms ?? 0}`,
    `Intent terms: ${statistics?.intentTerms ?? 0}`,
    `Neighborhoods: ${statistics?.neighborhoods ?? 0}`,
    `Semantic graph: ${semanticGraph?.nodes ?? 0} nodes, ${semanticGraph?.links ?? 0} links`,
    "",
    "Top features:",
    ...topFeatures.slice(0, 10).map((feature) => {
      const item = feature as JsonObject;
      const owners = Array.isArray(item.owners) ? item.owners.join(", ") : "";
      return `  ${item.name} (${item.nodes} nodes, confidence ${item.confidence})${owners ? ` - ${owners}` : ""}`;
    }),
  ].join("\n");
}

function historyArtifactSummary(artifact: HistoryArtifact): JsonObject {
  return {
    version: artifact.version,
    graphHash: artifact.graphHash,
    repository: artifact.repository.name,
    deterministicHash: artifact.deterministicHash,
    commits: serializeJsonValue(artifact.commits),
    statistics: artifact.statistics,
    topHotspots: artifact.hotspots.nodes.slice(0, 10).map((node) => serializeHistoryNode(node)) as unknown as JsonValue,
    topOwners: artifact.ownership.nodes.slice(0, 10).map((node) => ({
      nodeId: node.nodeId,
      name: node.name,
      file: node.file,
      owner: node.ownership.owner,
      confidence: node.ownershipConfidence,
      busFactor: node.ownership.busFactor,
    })) as unknown as JsonValue,
    driftWarnings: artifact.drift.features
      .filter((feature) => feature.warning)
      .slice(0, 10)
      .map((feature) => ({
        feature: feature.name,
        warning: feature.warning,
        files: feature.files.length,
        coupling: feature.currentCoupling,
      })) as unknown as JsonValue,
  };
}

function historyQueryFromCli(cli: ParsedCli, action: string): string {
  if (action === "hotspots" || action === "churn") {
    return flagString(cli, "query", "");
  }
  if (action === "inspect") {
    const first = cli.positional[0];
    const queryParts = first === "inspect" ? cli.positional.slice(1) : cli.positional;
    return flagString(cli, "query", queryParts.join(" "));
  }
  return flagString(cli, "query", cli.positional.slice(1).join(" "));
}

function executeHistoryQuery(
  action: string,
  query: string,
  intelligence: ReturnType<typeof createIntelligence>,
  artifact: HistoryArtifact,
  requestedLimit: number,
): JsonObject {
  const limit = Math.max(1, Math.min(Number.isFinite(requestedLimit) ? requestedLimit : 10, 100));
  if (action === "inspect" && !query) {
    return historyArtifactSummary(artifact);
  }
  if (action === "hotspots") {
    return {
      kind: "hotspots",
      nodes: intelligence.hotspots({ limit }).map((node) => serializeHistoryNode(node)) as unknown as JsonValue,
    };
  }
  if (action === "churn") {
    return {
      kind: "churn",
      nodes: intelligence.churn({ limit }).map((node) => serializeHistoryNode(node)) as unknown as JsonValue,
    };
  }
  if (action === "feature") {
    return {
      kind: "feature",
      query,
      features: historyFeaturesForQuery(artifact, query, limit) as unknown as JsonValue,
    };
  }
  if (!query) {
    throw new OntolyCliError({
      code: "ONTOLY5403",
      message: `${action} requires a node, symbol, feature, or file query.`,
      suggestion: `Use ontoly ${action} UserService or pass --query "UserService".`,
      docs: "docs/repository-intelligence.md#cli",
    });
  }

  if (action === "cochanges") {
    return {
      kind: "cochanges",
      query,
      relationships: intelligence.cochanges(query, { limit }).map((relationship) => serializeCochange(relationship)) as unknown as JsonValue,
    };
  }

  const node = intelligence.history(query);
  const ownership = intelligence.ownership(query);
  const stability = intelligence.stability(query);
  const result = {
    kind: action,
    query,
    node: node ? serializeHistoryNode(node) : null,
    ownership: ownership ?? null,
    stability: stability ?? null,
    cochanges: intelligence.cochanges(query, { limit: Math.min(limit, 5) }).map((relationship) => serializeCochange(relationship)),
  };
  return result as unknown as JsonObject;
}

function formatHistoryQueryResult(action: string, query: string, result: JsonObject): string {
  if (action === "inspect" && !query) {
    const statistics = result.statistics as JsonObject | undefined;
    const commits = result.commits as JsonObject | undefined;
    return [
      `Repository intelligence ${result.version}`,
      `Graph hash: ${result.graphHash}`,
      `History hash: ${result.deterministicHash}`,
      "",
      `Commits: ${statistics?.commits ?? commits?.total ?? 0}`,
      `Files with history: ${statistics?.files ?? 0}`,
      `Nodes with history: ${statistics?.nodesWithHistory ?? 0}`,
      `Contributors: ${statistics?.contributors ?? 0}`,
      `Co-changes: ${statistics?.cochanges ?? 0}`,
      `Hotspots: ${statistics?.hotspots ?? 0}`,
      `Drift warnings: ${statistics?.driftWarnings ?? 0}`,
    ].join("\n");
  }

  if (action === "hotspots" || action === "churn") {
    const nodes = Array.isArray(result.nodes) ? result.nodes as JsonObject[] : [];
    return [
      action === "hotspots" ? "Hotspots" : "Churn",
      ...nodes.map((node) => formatHistoryNodeLine(node)),
    ].join("\n");
  }

  if (action === "feature") {
    const features = Array.isArray(result.features) ? result.features as JsonObject[] : [];
    return [
      `Feature history: ${query || "all"}`,
      ...features.map((feature) =>
        `${feature.name} - ${feature.files} files, ${feature.currentCoupling} coupling${feature.warning ? `, ${feature.warning}` : ""}`,
      ),
    ].join("\n");
  }

  if (action === "cochanges") {
    const relationships = Array.isArray(result.relationships) ? result.relationships as JsonObject[] : [];
    return [
      `Co-changes: ${query}`,
      ...relationships.map((relationship) =>
        `${relationship.leftFile} <-> ${relationship.rightFile} (${relationship.count} commits, score ${relationship.score})`,
      ),
    ].join("\n");
  }

  const node = result.node as JsonObject | null;
  if (!node) {
    return `No repository history found for ${query}.`;
  }
  const ownership = result.ownership as JsonObject | null;
  const stability = result.stability as JsonObject | null;
  return [
    `${node.name}`,
    `Stable ID: ${node.nodeId}`,
    `File: ${node.file ?? "unknown"}`,
    `Owner: ${ownership?.owner ?? "unknown"} (${ownership?.confidence ?? 0}% confidence)`,
    `Bus factor: ${ownership?.busFactor ?? 0}`,
    `Modified: ${node.modificationCount} commits`,
    `Hotspot: ${node.hotspotScore}`,
    `Churn: ${node.churnScore}`,
    `Stability: ${stability?.classification ?? "unknown"} (${stability?.stabilityScore ?? 0})`,
  ].join("\n");
}

function serializeHistoryNode(node: NodeHistory): JsonObject {
  return {
    nodeId: node.nodeId,
    name: node.name,
    kind: node.kind,
    file: node.file,
    modificationCount: node.modificationCount,
    owner: node.ownership.owner,
    ownershipConfidence: node.ownershipConfidence,
    busFactor: node.ownership.busFactor,
    hotspotScore: node.hotspotScore,
    churnScore: node.churnScore,
    stabilityScore: node.stabilityScore,
    firstIntroductionCommit: node.firstIntroductionCommit,
    lastModification: node.lastModification,
    categoryRatios: node.categoryRatios,
  } as unknown as JsonObject;
}

function serializeCochange(relationship: CoChangeRelationship): JsonObject {
  return {
    id: relationship.id,
    leftFile: relationship.leftFile,
    rightFile: relationship.rightFile,
    leftNodeIds: relationship.leftNodeIds,
    rightNodeIds: relationship.rightNodeIds,
    count: relationship.count,
    score: relationship.score,
    categories: relationship.categories,
    lastCommit: relationship.lastCommit,
  } as unknown as JsonObject;
}

function historyFeaturesForQuery(artifact: HistoryArtifact, query: string, limit: number): readonly JsonObject[] {
  const terms = new Set(historyTerms(query));
  return artifact.drift.features
    .map((feature) => {
      const featureTerms = historyTerms(`${feature.id} ${feature.name} ${feature.files.join(" ")}`);
      const overlap = featureTerms.filter((term) => terms.size === 0 || terms.has(term));
      return {
        feature,
        score: overlap.length + (feature.warning ? 1 : 0),
      };
    })
    .filter((item) => terms.size === 0 || item.score > 0)
    .sort((left, right) => right.score - left.score || compareCodeUnits(left.feature.name, right.feature.name))
    .slice(0, limit)
    .map(({ feature }) => serializeJsonObject({
      id: feature.id,
      name: feature.name,
      files: feature.files.length,
      nodeIds: [...feature.nodeIds],
      timeline: feature.timeline.map((item) => ({ ...item })),
      currentCoupling: feature.currentCoupling,
      complexityTrend: feature.complexityTrend,
      couplingTrend: feature.couplingTrend,
      cohesion: feature.cohesion,
      warning: feature.warning,
    }));
}

function historyTerms(value: string): readonly string[] {
  return uniqueStrings(value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .map((term) => term.trim())
    .filter((term) => term.length > 1));
}

function formatHistoryNodeLine(node: JsonObject): string {
  return `${node.name} (${node.file ?? "unknown"}) - hotspot ${node.hotspotScore}, churn ${node.churnScore}, owner ${node.owner ?? "unknown"}`;
}

function serializeJsonObject(value: unknown): JsonObject {
  return JSON.parse(stableStringify(value)) as JsonObject;
}

function serializeJsonValue(value: unknown): JsonValue {
  return JSON.parse(stableStringify(value)) as JsonValue;
}

function enhancerConfigurationFromCli(cli: ParsedCli, target: string): JsonObject {
  const evidenceQuery = flagString(cli, "query", flagString(cli, "task", ""));
  if ((target === "evidence-pack" || target === "EvidencePack") && evidenceQuery) {
    return { evidenceQuery };
  }
  return {};
}

function enhancerManifestById(
  enhancers: readonly Enhancer[],
  manifests: readonly EnhancerManifest[],
  id: string,
): EnhancerManifest | undefined {
  return enhancers.find((enhancer) => enhancer.id === id)?.manifest()
    ?? manifests.find((manifest) => manifest.id === id);
}

function selectEnhancersForRun(enhancers: readonly Enhancer[], target: string): readonly Enhancer[] {
  const sorted = [...enhancers].sort((left, right) => compareCodeUnits(left.id, right.id));
  if (target === "all") {
    return sorted;
  }

  const byId = new Map(sorted.map((enhancer) => [enhancer.id, enhancer] as const));
  const byArtifact = new Map<string, Enhancer>();
  for (const enhancer of sorted) {
    for (const artifact of enhancer.produces) {
      byArtifact.set(artifact.id, enhancer);
    }
  }

  const root = byId.get(target) ?? byArtifact.get(target);
  if (!root) {
    throw new OntolyCliError({
      code: "ONTOLY5004",
      message: `Enhancer not found: ${target}`,
      suggestion: "Run ontoly enhancer list and use an enhancer id or produced artifact id.",
      docs: "docs/enhancers.md#cli",
    });
  }

  const selected = new Map<string, Enhancer>();
  const visit = (enhancer: Enhancer): void => {
    if (selected.has(enhancer.id)) {
      return;
    }
    for (const dependency of enhancer.dependencies()) {
      const dependencyEnhancer = byId.get(dependency) ?? byArtifact.get(dependency);
      if (dependencyEnhancer) {
        visit(dependencyEnhancer);
      }
    }
    for (const requirement of enhancer.requires) {
      if (requirement.optional) {
        continue;
      }
      const producer = byArtifact.get(requirement.artifact);
      if (producer) {
        visit(producer);
      }
    }
    selected.set(enhancer.id, enhancer);
  };

  visit(root);
  return [...selected.values()].sort((left, right) => compareCodeUnits(left.id, right.id));
}

async function createFileEnhancerCache(root: string, outputDir: string): Promise<EnhancerCache> {
  const cachePath = join(root, outputDir, "enhancers", "cache.json");
  let entries: Record<string, EnhancerRunResult> = {};
  try {
    const cacheStats = await stat(cachePath);
    if (cacheStats.size <= ENHANCER_CACHE_MAX_BYTES) {
      entries = JSON.parse(await readFile(cachePath, "utf8")) as Record<string, EnhancerRunResult>;
    } else {
      logger.debug(`Skipping oversized enhancer cache ${cachePath} (${cacheStats.size} bytes).`);
    }
  } catch {
    entries = {};
  }
  const memory = createMemoryEnhancerCache(entries);

  return {
    get: (key) => memory.get(key),
    has: (key) => memory.has(key),
    set: async (key, value) => {
      await memory.set(key, value);
      if (shouldSkipDiskEnhancerCache(value)) {
        return;
      }
      entries[key] = value;
      await mkdir(dirname(cachePath), { recursive: true });
      await writeJsonFile(cachePath, entries);
    },
  };
}

async function writeEnhancerArtifacts(
  root: string,
  outputDir: string,
  result: EnhancerPipelineResult,
): Promise<string> {
  const directory = join(root, outputDir, "enhancers");
  const artifactDirectory = join(directory, "artifacts");
  await mkdir(artifactDirectory, { recursive: true });

  for (const artifact of result.artifacts) {
    const path = join(artifactDirectory, artifactFileName(artifact));
    await writeArtifactFile(path, artifact);
  }

  const summary = enhancerPipelineResultToJson(result);
  const summaryPath = join(directory, "summary.json");
  await writeJsonFile(summaryPath, summary);
  return summaryPath;
}

function enhancerPipelineResultToJson(result: EnhancerPipelineResult): JsonObject {
  return {
    graphHash: result.graphHash,
    deterministicHash: result.deterministicHash,
    statistics: result.statistics,
    executions: result.executions.map((execution) => ({
      enhancerId: execution.enhancerId,
      status: execution.status,
      cacheKey: execution.cacheKey,
      artifacts: execution.artifacts.map((artifact) => artifact.descriptor.id),
      durationMs: execution.durationMs,
      statistics: execution.statistics,
    })) as unknown as JsonValue,
    artifacts: result.artifacts.map((artifact) => ({
      id: artifact.descriptor.id,
      kind: artifact.descriptor.kind,
      version: artifact.descriptor.version,
      hash: artifact.hash,
      graphHash: artifact.graphHash,
      dependencies: artifact.dependencies,
      mediaType: artifact.descriptor.schema.mediaType,
      producedBy: artifact.provenance.producedBy,
    })) as unknown as JsonValue,
    diagnostics: result.diagnostics as unknown as JsonValue,
  };
}

function capabilityArtifactStatistics(value: JsonValue): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const object = value as JsonObject;
  const evidence = Array.isArray(object.evidence) ? object.evidence.length : 0;
  const recommendations = Array.isArray(object.recommendations) ? object.recommendations.length : 0;
  const diagnostics = Array.isArray(object.diagnostics) ? object.diagnostics.length : 0;
  return {
    evidence,
    recommendations,
    diagnostics,
  };
}

function enhancerLoggerFromCli() {
  return {
    info: (message: string) => logger.debug(message),
    warning: (message: string) => logger.warning(message),
    error: (message: string) => logger.error(message),
    debug: (message: string) => logger.debug(message),
  };
}

function artifactFileName(artifact: OntolyArtifact): string {
  const base = kebabCaseCli(artifact.descriptor.id);
  switch (artifact.descriptor.schema.mediaType) {
    case "text/markdown":
      return `${base}.md`;
    case "text/vnd.mermaid":
      return `${base}.mmd`;
    case "text/html":
      return `${base}.html`;
    default:
      return `${base}.json`;
  }
}

function shouldSkipDiskEnhancerCache(result: EnhancerRunResult): boolean {
  return result.artifacts.some((artifact) => ENHANCER_DISK_CACHE_EXCLUDED_ARTIFACTS.has(artifact.descriptor.id));
}

async function writeArtifactFile(path: string, artifact: OntolyArtifact): Promise<void> {
  if (typeof artifact.data === "string") {
    await writeFile(path, artifact.data.endsWith("\n") ? artifact.data : `${artifact.data}\n`, "utf8");
    return;
  }
  await writeJsonFile(path, artifact.data);
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  const file = await open(path, "w");
  let buffer = "";
  let bufferedBytes = 0;
  const flush = async (): Promise<void> => {
    if (buffer.length === 0) {
      return;
    }
    await file.write(buffer, undefined, "utf8");
    buffer = "";
    bufferedBytes = 0;
  };
  try {
    for (const chunk of stableJsonChunks(value)) {
      buffer += chunk;
      bufferedBytes += Buffer.byteLength(chunk);
      if (bufferedBytes >= JSON_WRITE_BUFFER_BYTES) {
        await flush();
      }
    }
    buffer += "\n";
    await flush();
  } finally {
    await file.close();
  }
}

function* stableJsonChunks(value: unknown, seen: WeakSet<object> = new WeakSet<object>(), path = "$"): Iterable<string> {
  if (value === null || typeof value !== "object") {
    yield JSON.stringify(value) ?? "null";
    return;
  }

  if (seen.has(value)) {
    throw new Error(`Cannot serialize cyclic enhancer artifact data at ${path}.`);
  }
  seen.add(value);

  if (Array.isArray(value)) {
    yield "[";
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) {
        yield ",";
      }
      yield* stableJsonChunks(value[index], seen, `${path}[${index}]`);
    }
    yield "]";
    seen.delete(value);
    return;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => compareCodeUnits(left, right));
  yield "{";
  for (let index = 0; index < entries.length; index += 1) {
    const [key, entry] = entries[index]!;
    if (index > 0) {
      yield ",";
    }
    yield JSON.stringify(key);
    yield ":";
    yield* stableJsonChunks(entry, seen, `${path}.${key}`);
  }
  yield "}";
  seen.delete(value);
}

function optionalArtifact<T extends JsonValue>(artifact: OntolyArtifact<T> | undefined): readonly OntolyArtifact<T>[] {
  return artifact ? [artifact] : [];
}

function compareEnhancerIssuesForCli(left: EnhancerValidationIssue, right: EnhancerValidationIssue): number {
  return compareCodeUnits(`${left.severity}:${left.code}:${left.enhancerId ?? ""}:${left.artifactId ?? ""}:${left.message}`, `${right.severity}:${right.code}:${right.enhancerId ?? ""}:${right.artifactId ?? ""}:${right.message}`);
}

function kebabCaseCli(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function architectureSummary(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const nodes = query.findNodes();
  const frameworks = nodes.filter((node) => node.type === "Framework").map(serializeNode);
  const packages = nodes.filter((node) => node.type === "Package").map(serializeNode);
  const services = nodes.filter((node) => node.type === "Service").map(serializeNode);
  const repositories = nodes.filter((node) => node.type === "Repository").map(serializeNode);
  const routes = nodes.filter((node) => node.type === "Route").map(serializeNode);
  const configuration = nodes
    .filter((node) => node.type === "Configuration" || node.type === "EnvironmentVariable")
    .map(serializeNode);

  return {
    repository: query.graph.repository.name,
    hash: query.graph.metadata.deterministicHash,
    statistics: query.stats() as unknown as JsonObject,
    frameworks,
    packages,
    services,
    repositories,
    routes,
    configuration,
  };
}

function createReport(query: ReturnType<typeof createQueryEngine>, target: string): JsonObject {
  switch (target) {
    case "api":
      return apiReport(query);
    case "dependencies":
      return dependencyReport(query);
    case "configuration":
      return configurationReport(query);
    case "framework":
      return semanticEntityReportToJson(createSemanticEntityReport(query.graph, "framework"));
    case "frameworks":
      return frameworkReport(query);
    case "controllers":
      return semanticEntityReportToJson(createSemanticEntityReport(query.graph, "controllers"));
    case "routes":
      return semanticEntityReportToJson(createSemanticEntityReport(query.graph, "routes"));
    case "modules":
      return semanticEntityReportToJson(createSemanticEntityReport(query.graph, "modules"));
    case "providers":
      return semanticEntityReportToJson(createSemanticEntityReport(query.graph, "providers"));
    case "workspace":
      return workspaceReport(query);
    case "architecture":
    case "summary":
      return {
        title: "Architecture Summary",
        ...architectureSummary(query),
      };
    default:
      throw new Error(`Unknown report: ${target}. Expected summary, architecture, api, dependencies, configuration, framework, frameworks, controllers, routes, modules, providers, or workspace.`);
  }
}

function semanticEntityReportToJson(report: SemanticEntityReport): JsonObject {
  return {
    title: report.title,
    repository: report.repository,
    graphHash: report.graphHash,
    items: [...report.items],
    diagnostics: report.diagnostics.map(serializeDiagnostic),
  };
}

function apiReport(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const routes = query.routes().map((route) => ({
    ...serializeNode(route),
    handlers: query.outgoing(route.id, ["HANDLES"]).map((edge) => serializeNodeOrEdgeTarget(query, edge)),
    middleware: query.outgoing(route.id, ["USES"]).map((edge) => serializeNodeOrEdgeTarget(query, edge)),
    authorization: query.incoming(route.id, ["AUTHORIZES"]).map((edge) => serializeNodeOrEdgeSource(query, edge)),
  }));
  const operations = query.findNodes({ type: "Operation" }).map(serializeNode);

  return {
    title: "API Report",
    routes,
    operations,
  };
}

function dependencyReport(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const packages = query.findNodes({ type: "Package" }).map((node) => ({
    ...serializeNode(node),
    dependencies: query.outgoing(node.id, ["DEPENDS_ON"]).map((edge) => ({
      edge: serializeEdge(edge),
      target: serializeNodeOrEdgeTarget(query, edge),
      metadata: edge.metadata ?? {},
    })),
    frameworks: query.outgoing(node.id, ["USES"]).map((edge) => serializeNodeOrEdgeTarget(query, edge)),
  }));
  const cycles = query.detectCycles(["DEPENDS_ON", "IMPORTS"]).map((cycle) => [...cycle]);

  return {
    title: "Dependency Report",
    packages,
    cycles,
  };
}

function configurationReport(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const configuration = query.findNodes()
    .filter((node) => node.type === "Configuration" || node.type === "EnvironmentVariable" || node.type === "BuildTarget")
    .map((node) => ({
      ...serializeNode(node),
      incoming: query.incoming(node.id, ["CONFIGURES", "READS", "WRITES"]).map(serializeEdge),
      outgoing: query.outgoing(node.id, ["CONFIGURES", "READS", "WRITES"]).map(serializeEdge),
    }));

  return {
    title: "Configuration Report",
    configuration,
  };
}

function frameworkReport(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const frameworks = query.findNodes({ type: "Framework" }).map((node) => ({
    ...serializeNode(node),
    users: query.incoming(node.id, ["USES", "REGISTERED_IN", "PROVIDES"]).map((edge) => serializeNodeOrEdgeSource(query, edge)),
  }));

  return {
    title: "Framework Report",
    frameworks,
  };
}

function workspaceReport(query: ReturnType<typeof createQueryEngine>): JsonObject {
  const workspaces = query.findNodes({ type: "Workspace" }).map((node) => ({
    ...serializeNode(node),
    contains: query.outgoing(node.id, ["CONTAINS"]).map((edge) => serializeNodeOrEdgeTarget(query, edge)),
  }));
  const scripts = query.findNodes({ type: "Script" }).map((node) => ({
    ...serializeNode(node),
    executes: query.outgoing(node.id, ["EXECUTES"]).map((edge) => serializeNodeOrEdgeTarget(query, edge)),
  }));
  const pipelines = query.findNodes({ type: "Pipeline" }).map(serializeNode);
  const workflows = query.findNodes({ type: "Workflow" }).map(serializeNode);

  return {
    title: "Workspace Report",
    workspaces,
    scripts,
    pipelines,
    workflows,
  };
}

function serializeNodeOrEdgeTarget(
  query: ReturnType<typeof createQueryEngine>,
  edge: SoftwareGraphEdge,
): JsonObject {
  return serializeNodeOrMissing(query, edge.to);
}

function serializeNodeOrEdgeSource(
  query: ReturnType<typeof createQueryEngine>,
  edge: SoftwareGraphEdge,
): JsonObject {
  return serializeNodeOrMissing(query, edge.from);
}

function serializeNodeOrMissing(query: ReturnType<typeof createQueryEngine>, id: string): JsonObject {
  const node = query.findNode(id);
  return node ? serializeNode(node) : { id, missing: true };
}

function inspectTarget(query: ReturnType<typeof createQueryEngine>, target: string): JsonObject {
  const fileNodes = query.findByFile(target);

  if (fileNodes.length > 0) {
    const module = fileNodes.find((node) => node.type === "Module");
    return {
      kind: "file",
      file: target,
      module: module ? serializeNode(module) : null,
      nodes: fileNodes.map(serializeNode),
      imports: module ? query.outgoing(module.id, ["IMPORTS"]).map(serializeEdge) : [],
      exports: module ? query.outgoing(module.id, ["EXPORTS"]).map(serializeEdge) : [],
      diagnostics: query.graph.diagnostics
        .filter((diagnostic) => diagnostic.span?.file === target)
        .map(serializeDiagnostic),
    };
  }

  const node = resolveNode(query, target);
  return {
    kind: "node",
    node: serializeNode(node),
    metadata: node.metadata ?? {},
    source: node.span ? serializeSpan(node.span) : null,
    callers: query.callers(node.id).map(serializeNode),
    callees: query.callees(node.id).map(serializeNode),
    incoming: query.incoming(node.id).map(serializeEdge),
    outgoing: query.outgoing(node.id).map(serializeEdge),
    related: query.related(node.id).map(serializeNode),
    diagnostics: query.graph.diagnostics.filter((diagnostic) => diagnostic.nodeId === node.id).map(serializeDiagnostic),
    ...unresolvedCallFields(query, node),
  };
}

function unresolvedCallFields(query: ReturnType<typeof createQueryEngine>, node: SoftwareGraphNode): JsonObject {
  const unresolvedCalls = createUnresolvedCallReport(query, node);
  return unresolvedCalls ? { unresolvedCalls } : {};
}

// A name without a node of its own, such as a wrapped export, can resolve to the import that mentions it.
function describeUncallableNode(node: SoftwareGraphNode, callerCount: number): JsonObject {
  const isCallable = node.type === "Function" || node.type === "Method";
  return isCallable || callerCount > 0
    ? {}
    : { warning: `The target resolved to ${node.type} ${node.name}, not to a function or method, so its callers may not be recorded; search the source before relying on this.` };
}

function executeQueryOperation(
  query: ReturnType<typeof createQueryEngine>,
  operation: string,
  target: string | undefined,
  depth: number,
): JsonObject {
  const readNode = (): SoftwareGraphNode => {
    if (!target) {
      throw new Error(`query ${operation} requires a target.`);
    }

    return resolveNode(query, target);
  };

  switch (operation) {
    case "find":
      return { nodes: query.findNodes(target ?? "").map(serializeNode) };
    case "callers": {
      const node = readNode();
      const callers = query.callers(node.id).map(serializeNode);
      return { node: serializeNode(node), callers, ...unresolvedCallFields(query, node), ...describeUncallableNode(node, callers.length) };
    }
    case "callees": {
      const node = readNode();
      return { node: serializeNode(node), callees: query.callees(node.id).map(serializeNode) };
    }
    case "dependencies": {
      const node = readNode();
      return { node: serializeNode(node), traversal: serializeTraversal(query.dependencies(node.id, depth)) };
    }
    case "dependents": {
      const node = readNode();
      return { node: serializeNode(node), traversal: serializeTraversal(query.dependents(node.id, depth)), ...unresolvedCallFields(query, node) };
    }
    case "related": {
      const node = readNode();
      return { node: serializeNode(node), related: query.related(node.id).map(serializeNode), ...unresolvedCallFields(query, node) };
    }
    case "impact": {
      const node = readNode();
      return createImpactReport(query, node, depth);
    }
    case "routes":
      return { nodes: query.routes().map(serializeNode) };
    case "frameworks":
      return { nodes: query.findNodes({ type: "Framework" }).map(serializeNode) };
    case "configuration":
      return {
        nodes: query.findNodes()
          .filter((node) => node.type === "Configuration" || node.type === "EnvironmentVariable")
          .map(serializeNode),
      };
    case "cycles":
      return { cycles: query.detectCycles().map((cycle) => [...cycle]) };
    default:
      throw new Error(`Unknown query operation: ${operation}`);
  }
}

function createImpactReport(
  query: ReturnType<typeof createQueryEngine>,
  node: SoftwareGraphNode,
  depth: number,
): JsonObject {
  const dependents = query.dependents(node.id, depth);
  const dependencies = query.dependencies(node.id, Math.max(1, Math.min(depth, 2)));
  const impactedNodes = uniqueNodes([...dependents.nodes, ...dependencies.nodes]);
  const evidenceEdges = uniqueEdges([...dependents.edges, ...dependencies.edges]);

  return {
    node: serializeNodeWithMetadata(node),
    traversal: serializeTraversal(dependents),
    dependents: serializeTraversal(dependents),
    dependencies: serializeTraversal(dependencies),
    affected: {
      routes: serializeNodesByType(impactedNodes, ["Route"]),
      controllers: serializeNodesByType(impactedNodes, ["Controller"]),
      services: serializeNodesByType(impactedNodes, ["Service"]),
      modules: serializeNodesByType(impactedNodes, ["Module"]),
      repositories: serializeNodesByType(impactedNodes, ["Repository"]),
      configuration: serializeNodesByType(impactedNodes, ["Configuration", "EnvironmentVariable"]),
      permissions: serializeNodesByType(impactedNodes, ["Permission"]),
      resources: serializeNodesByType(impactedNodes, ["Resource", "Model", "DatabaseTable"]),
      externalBoundaries: impactedNodes
        .filter(isExternalBoundaryNode)
        .sort(compareNodesById)
        .map(serializeNodeWithMetadata),
    },
    evidence: evidenceEdges.map(serializeEdge),
    ...unresolvedCallFields(query, node),
  };
}

function serializeNodesByType(
  nodes: readonly SoftwareGraphNode[],
  types: readonly SoftwareGraphNode["type"][],
): JsonObject[] {
  const typeSet = new Set(types);
  return nodes.filter((node) => typeSet.has(node.type)).sort(compareNodesById).map(serializeNodeWithMetadata);
}

function isExternalBoundaryNode(node: SoftwareGraphNode): boolean {
  return (
    node.metadata?.external === true ||
    node.type === "Package" ||
    node.type === "Dependency" ||
    node.type === "Framework" ||
    node.type === "Resource" ||
    node.type === "DatabaseTable" ||
    node.type === "EnvironmentVariable" ||
    node.type === "Configuration"
  );
}

function uniqueNodes(nodes: readonly SoftwareGraphNode[]): readonly SoftwareGraphNode[] {
  return [...new Map(nodes.map((node) => [node.id, node] as const)).values()].sort(compareNodesById);
}

function uniqueEdges(edges: readonly SoftwareGraphEdge[]): readonly SoftwareGraphEdge[] {
  return [...new Map(edges.map((edge) => [edge.id, edge] as const)).values()]
    .sort((left, right) => compareCodeUnits(left.id, right.id));
}

function compareNodesById(left: SoftwareGraphNode, right: SoftwareGraphNode): number {
  return compareCodeUnits(left.id, right.id);
}

function resolveNode(
  query: ReturnType<typeof createQueryEngine>,
  value: string,
): SoftwareGraphNode {
  const matches = query.resolve(value);

  if (matches.length === 1 && matches[0]) {
    return matches[0];
  }

  if (matches.length > 1) {
    const candidates = listLikelyCandidates(query, value, matches);
    throw new OntolyCliError({
      code: "ONTOLY1003",
      message: `Ambiguous node "${value}": it matches ${candidates.total} nodes.`,
      suggestion: [
        describeCandidates(candidates),
        "To narrow it, use a qualified name such as Class.method, or run ontoly inspect <file> to list the ids in a file.",
      ].join("\n"),
      docs: "docs/getting-started/query-the-graph",
      details: { candidateCount: candidates.total, candidates: candidates.nodes.map(serializeNode) },
    });
  }

  throw new OntolyCliError({
    code: "ONTOLY1004",
    message: `Node not found: ${value}`,
    suggestion: "Run ontoly inspect or ontoly query find <name> to discover matching nodes.",
    docs: "docs/getting-started/query-the-graph",
  });
}

function serializeNode(node: SoftwareGraphNode): JsonObject {
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    file: node.file,
    span: node.span ? serializeSpan(node.span) : undefined,
  };
}

function serializeNodeWithMetadata(node: SoftwareGraphNode): JsonObject {
  return {
    ...serializeNode(node),
    metadata: node.metadata,
  };
}

function serializeEdge(edge: SoftwareGraphEdge): JsonObject {
  return {
    id: edge.id,
    type: edge.type,
    from: edge.from,
    to: edge.to,
  };
}

function serializeSpan(span: SourceSpan): JsonObject {
  return {
    file: span.file,
    startLine: span.startLine,
    startColumn: span.startColumn,
    endLine: span.endLine,
    endColumn: span.endColumn,
  };
}

function serializeDiagnostic(diagnostic: SoftwareGraphDiagnostic): JsonObject {
  return {
    id: diagnostic.id,
    code: diagnostic.code,
    severity: diagnostic.severity,
    message: diagnostic.message,
    nodeId: diagnostic.nodeId,
    edgeId: diagnostic.edgeId,
    span: diagnostic.span ? serializeSpan(diagnostic.span) : undefined,
    metadata: diagnostic.metadata,
  };
}

function serializeMcpError(error: unknown): JsonObject {
  if (error instanceof McpCapabilityError) {
    return {
      error: {
        code: error.code,
        explanation: error.explanation,
        expectedSchema: error.expectedSchema,
        suggestedFix: error.suggestedFix,
      },
    };
  }

  return {
    error: {
      code: "MCP_INTERNAL_ERROR",
      explanation: error instanceof Error ? error.message : String(error),
      suggestedFix: "Check the request JSON and retry. Run ontoly mcp --list to inspect supported capabilities.",
    },
  };
}

function serializeTraversal(traversal: GraphTraversal): JsonObject {
  return {
    startId: traversal.startId,
    order: [...traversal.order],
    nodes: traversal.nodes.map(serializeNode),
    edges: traversal.edges.map(serializeEdge),
  };
}

function executeSearch(
  index: SemanticIndex,
  query: string,
  category: SearchCategory,
  limit: number,
  command: string,
): SemanticSearchResult {
  const options = { limit, category };

  switch (category) {
    case "symbol":
      return findSymbol(index, query, options);
    case "feature":
      return findFeature(index, query, options);
    case "configuration":
      return searchConfiguration(index, query, options);
    case "environment":
      return findEnvironment(index, query, options);
    case "route":
      return searchRoute(index, query, options);
    case "entrypoint":
      return findEntryPoint(index, query, options);
    case "repository":
      return findRepositoryConcept(index, query, options);
    case "concept":
      return command === "locate" ? findFeature(index, query, { ...options, category: "feature" }) : findConcept(index, query, options);
  }
}

function searchCategoryFromCli(cli: ParsedCli): SearchCategory {
  const value = flagString(cli, "category", "");
  if (!value) {
    if (cli.command === "locate") {
      return "feature";
    }
    return "concept";
  }

  if (isSearchCategory(value)) {
    return value;
  }

  throw new OntolyCliError({
    code: "ONTOLY1011",
    message: `Unknown search category: ${value}`,
    suggestion: "Use one of: concept, symbol, feature, configuration, environment, route, entrypoint, repository.",
    docs: "docs/cli.md#search",
  });
}

function isSearchCategory(value: string): value is SearchCategory {
  return ["concept", "symbol", "feature", "configuration", "environment", "route", "entrypoint", "repository"].includes(value);
}

function searchResultToJson(result: SemanticSearchResult): JsonObject {
  return {
    query: result.query,
    category: result.category,
    confidence: result.confidence,
    recommendedCapability: result.recommendedCapability,
    latencyMs: result.latencyMs,
    matchedConcepts: [...result.matchedConcepts],
    intent: {
      normalized: result.intent.normalized,
      tokens: [...result.intent.tokens],
      expandedTerms: [...result.intent.expandedTerms],
    },
    candidates: result.candidates.map(candidateToJson),
    evidence: [...result.evidence],
    runNext: [...searchRunNext(result)],
  };
}

function candidateToJson(candidate: SemanticCandidate): JsonObject {
  return {
    id: candidate.nodeId,
    type: candidate.kind,
    name: candidate.displayName,
    score: candidate.score,
    confidence: candidate.confidence,
    matchedTerms: [...candidate.matchedTerms],
    file: candidate.entry.filePath,
    package: candidate.entry.package,
    aliases: candidate.entry.aliases.slice(0, 12),
    reasons: candidate.reasons.map((reason) => ({
      factor: reason.factor,
      score: reason.score,
      evidence: reason.evidence,
    })),
  };
}

function formatSearchResult(result: SemanticSearchResult): string {
  const top = result.candidates[0];
  const lines = [
    "# Semantic Search",
    "",
    `Query: ${result.query}`,
    `Category: ${result.category}`,
    `Summary: ${top ? `${top.displayName} (${top.kind}) is the top ranked candidate.` : "No graph candidates matched."}`,
    `Confidence: ${result.confidence.toFixed(2)}`,
    `Recommended Capability: ${result.recommendedCapability}`,
    `Latency: ${result.latencyMs.toFixed(3)}ms`,
    "",
    "## Matched Concepts",
    result.matchedConcepts.length > 0 ? result.matchedConcepts.slice(0, 20).join(", ") : "none",
    "",
    "## Candidate Symbols",
  ];

  if (result.candidates.length === 0) {
    lines.push("none");
  } else {
    for (const candidate of result.candidates.slice(0, 10)) {
      const file = candidate.entry.filePath ? ` ${candidate.entry.filePath}` : "";
      lines.push(`- ${candidate.displayName} (${candidate.kind})`);
      lines.push(`  id: ${candidate.nodeId}`);
      lines.push(`  score: ${candidate.score.toFixed(2)} confidence: ${candidate.confidence.toFixed(2)}${file}`);
      const reasons = candidate.reasons.slice(0, 3).map((reason) => `${reason.factor} +${reason.score}`).join(", ");
      lines.push(`  evidence: ${reasons || "graph index match"}`);
    }
  }

  lines.push("", "## Evidence");
  lines.push(...(result.evidence.length > 0 ? result.evidence.map((item) => `- ${item}`) : ["none"]));
  lines.push("", "## Run Next");
  lines.push(...searchRunNext(result).map((command) => `- ${command}`));
  return lines.join("\n");
}

function searchRunNext(result: SemanticSearchResult): readonly string[] {
  const escaped = result.query.replaceAll("\"", "\\\"");
  const commands = [
    `ontoly evidence "${escaped}"`,
  ];
  const top = result.candidates[0];
  if (top) {
    commands.push(`ontoly inspect ${top.stableId}`);
    commands.push(`ontoly impact ${top.stableId} --mode local`);
  }
  if (result.recommendedCapability === "RequestTrace") {
    commands.push(`ontoly request-trace "${escaped}"`);
  } else if (result.recommendedCapability === "ConfigurationUsage") {
    commands.push(`ontoly explain "${escaped}" --json`);
  } else {
    commands.push(`ontoly implementation-plan "${escaped}" --budget 80`);
  }
  return commands;
}

function formatInspection(inspection: JsonObject): string {
  if (inspection.kind === "file") {
    const nodes = (inspection.nodes as readonly JsonObject[]).map((node) => `  ${node.type} ${node.id}`).join("\n");
    const imports = (inspection.imports as readonly JsonObject[]).map((edge) => `  ${edge.from} -> ${edge.to}`).join("\n") || "  none";
    const exports = (inspection.exports as readonly JsonObject[]).map((edge) => `  ${edge.from} -> ${edge.to}`).join("\n") || "  none";
    return [`File: ${inspection.file}`, "Nodes:", nodes || "  none", "Imports:", imports, "Exports:", exports].join("\n");
  }

  const node = inspection.node as JsonObject;
  const source = inspection.source as JsonObject | null;
  const callers = (inspection.callers as readonly JsonObject[]).map((item) => `  ${item.id}`).join("\n") || "  none";
  const callees = (inspection.callees as readonly JsonObject[]).map((item) => `  ${item.id}`).join("\n") || "  none";
  const incoming = (inspection.incoming as readonly JsonObject[]).map((edge) => `  ${edge.type} ${edge.from} -> ${edge.to}`).join("\n") || "  none";
  const outgoing = (inspection.outgoing as readonly JsonObject[]).map((edge) => `  ${edge.type} ${edge.from} -> ${edge.to}`).join("\n") || "  none";

  return [
    `${node.type}: ${node.id}`,
    `Name: ${node.name}`,
    `File: ${node.file ?? "n/a"}`,
    `Source: ${source ? `${source.file}:${source.startLine}:${source.startColumn}` : "n/a"}`,
    "Callers:",
    callers,
    "Callees:",
    callees,
    "Incoming:",
    incoming,
    "Outgoing:",
    outgoing,
    ...formatUnresolvedCalls(inspection),
  ].join("\n");
}

function formatSkillValidation(report: SkillValidationReport, output: string | undefined): string {
  const issueLines = report.issues
    .slice(0, 20)
    .map((issue) => `  ${issue.severity.toUpperCase()} ${issue.skill}: ${issue.message}`);

  return [
    "Ontoly Skills Validation",
    "",
    `Skills root: ${report.skillsRoot}`,
    `Status: ${report.status}`,
    `Skills: ${report.validSkills}/${report.totalSkills}`,
    `Agent evaluation: ${report.agentEvaluation.status}`,
    `Regression: ${report.agentEvaluation.regression.status}`,
    "",
    "Skills:",
    ...report.skills.map((skill) => `  ${skill.id} (${skill.version}) -> ${skill.capabilities.join(", ")}`),
    "",
    "Issues:",
    ...(issueLines.length ? issueLines : ["  none"]),
    ...(report.issues.length > issueLines.length ? [`  ... ${report.issues.length - issueLines.length} more`] : []),
    ...(output ? ["", "Reports:", `  ${join(output, "report.md")}`, `  ${join(output, "agent-evaluation.md")}`] : []),
  ].join("\n");
}

function formatTrace(trace: GraphTraversal): string {
  if (trace.order.length === 0) {
    return `No trace found from ${trace.startId}`;
  }

  return trace.order.join("\n↓\n");
}

function formatStats(stats: GraphStatistics): string {
  return [
    `Nodes: ${stats.nodeCount}${formatCountRecord(stats.nodeKinds)}`,
    `Edges: ${stats.edgeCount}${formatCountRecord(stats.relationshipCounts)}`,
    `Average degree: ${stats.averageDegree}`,
    `Maximum degree: ${stats.maximumDegree.nodeId ?? "none"} (${stats.maximumDegree.degree})`,
    `Disconnected components: ${stats.disconnectedComponents}`,
    `Cycles: ${stats.cycles.length}`,
    `Longest call chain: ${stats.longestCallChain.join(" -> ") || "none"}`,
    `Most imported module: ${stats.mostImportedModule.nodeId ?? "none"} (${stats.mostImportedModule.count})`,
    `Most depended upon service: ${stats.mostDependedUponService.nodeId ?? "none"} (${stats.mostDependedUponService.count})`,
    `Graph density: ${stats.graphDensity}`,
    `Largest component: ${stats.largestComponent}`,
    `Average path length: ${stats.averagePathLength ?? "n/a"}`,
  ].join("\n");
}

function formatArchitectureSummary(summary: JsonObject): string {
  const stats = summary.statistics as JsonObject;

  return [
    "# Architecture Summary",
    "",
    `Repository: ${summary.repository}`,
    `Graph hash: ${summary.hash}`,
    `Nodes: ${stats.nodeCount ?? 0}`,
    `Edges: ${stats.edgeCount ?? 0}`,
    "",
    `Frameworks: ${formatNodeList(summary.frameworks as readonly JsonObject[])}`,
    `Packages: ${formatNodeList(summary.packages as readonly JsonObject[])}`,
    `Services: ${formatNodeList(summary.services as readonly JsonObject[])}`,
    `Repositories: ${formatNodeList(summary.repositories as readonly JsonObject[])}`,
    `Routes: ${formatNodeList(summary.routes as readonly JsonObject[])}`,
    `Configuration: ${formatNodeList(summary.configuration as readonly JsonObject[])}`,
  ].join("\n");
}

function formatCapabilityResult(capability: CapabilityName, result: CapabilityResult): string {
  const graph = result.graph as JsonObject;
  const lines = [
    `# ${titleCase(capability)}`,
    "",
    result.summary,
    "",
    `Confidence: ${result.confidence.level} (${result.confidence.score.toFixed(2)})`,
    `Evidence: ${result.evidence.length}`,
    `Diagnostics: ${result.diagnostics.length}`,
    `Graph hash: ${String(graph.graphHash ?? "unknown")}`,
  ];

  const groups = Object.entries(result.affectedNodes)
    .filter(([, nodes]) => nodes.length > 0)
    .sort(([left], [right]) => compareCodeUnits(left, right));

  if (groups.length > 0) {
    lines.push("", "## Affected Graph");
    for (const [group, nodes] of groups) {
      lines.push(`- ${group}: ${formatSerializedNodeList(nodes)}`);
    }
  }

  if (result.diagnostics.length > 0) {
    lines.push("", "## Diagnostics");
    for (const diagnostic of result.diagnostics) {
      lines.push(`- ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);
    }
  }

  if (result.recommendations.length > 0) {
    lines.push("", "## Recommendations");
    for (const recommendation of result.recommendations) {
      lines.push(`- ${recommendation}`);
    }
  }

  return lines.join("\n");
}

function formatCapabilityBudgetStatus(value: unknown): string {
  if (!isJsonObject(value)) {
    return "COMPLETE";
  }
  const status = String(value.status ?? "COMPLETE");
  const reason = String(value.reason ?? "COMPLETE");
  const nodes = String(value.visitedNodes ?? "n/a");
  const edges = String(value.visitedEdges ?? "n/a");
  return `${status} (${reason}); visited nodes=${nodes}, edges=${edges}`;
}

function formatProfileResult(profile: CapabilityProfileReport): string {
  const budget = isJsonObject(profile.budget) ? profile.budget : {};
  const stages = Array.isArray(profile.stages) ? profile.stages.filter(isJsonObject) : [];
  const lines = [
    `# Profile: ${titleCase(profile.capability)}`,
    "",
    profile.summary,
    "",
    `Duration: ${profile.durationMs}ms`,
    `Confidence: ${profile.confidence.level} (${profile.confidence.score.toFixed(2)})`,
    `Status: ${String(budget.status ?? "complete")}`,
    `Reason: ${String(budget.reason ?? "COMPLETE")}`,
    `Visited nodes: ${String(budget.visitedNodes ?? "n/a")}`,
    `Visited edges: ${String(budget.visitedEdges ?? "n/a")}`,
    `Max depth reached: ${String(budget.maxDepthReached ?? "n/a")}`,
  ];

  lines.push("", "## Hotspots");
  for (const hotspot of profile.hotspots) {
    lines.push(`- ${hotspot}`);
  }

  if (stages.length > 0) {
    lines.push("", "## Stages");
    for (const stage of stages) {
      lines.push(`- ${String(stage.name ?? "stage")}: ${String(stage.durationMs ?? 0)}ms, ${String(stage.status ?? "complete")}, nodes ${String(stage.nodesVisited ?? "n/a")}, edges ${String(stage.edgesVisited ?? "n/a")}`);
    }
  }

  if (profile.diagnostics.length > 0) {
    lines.push("", "## Diagnostics");
    for (const diagnostic of profile.diagnostics) {
      lines.push(`- ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);
    }
  }

  return lines.join("\n");
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatSerializedNodeList(nodes: readonly SerializedNode[]): string {
  if (nodes.length === 0) {
    return "none";
  }

  const shown = nodes.slice(0, 8).map((node) => node.name || node.id);
  const remaining = nodes.length - shown.length;
  return `${shown.join(", ")}${remaining > 0 ? `, +${remaining} more` : ""}`;
}

function formatReport(report: JsonObject): string {
  const lines = [`# ${report.title ?? "Ontoly Report"}`, ""];

  for (const [key, value] of Object.entries(report).sort(([left], [right]) => compareCodeUnits(left, right))) {
    if (key === "title") {
      continue;
    }

    lines.push(`## ${titleCase(key)}`);
    lines.push(formatReportValue(value));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function formatReportValue(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "none";
    }

    return value.map((item) => `- ${formatReportScalar(item)}`).join("\n");
  }

  if (typeof value === "object" && value !== null) {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, entry]) => `- ${key}: ${formatReportScalar(entry)}`)
      .join("\n");
  }

  return String(value ?? "n/a");
}

function formatReportScalar(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    const id = typeof object.id === "string" ? object.id : undefined;
    const type = typeof object.type === "string" ? object.type : undefined;
    const name = typeof object.name === "string" ? object.name : undefined;

    if (id) {
      return `${type ? `${type} ` : ""}${id}${name && name !== id ? ` (${name})` : ""}`;
    }

    return JSON.stringify(value);
  }

  return String(value ?? "n/a");
}

function formatNodeList(nodes: readonly JsonObject[]): string {
  return nodes.length > 0
    ? nodes.map((node) => `${node.type} ${node.id}`).join(", ")
    : "none";
}

function architectureMermaid(query: ReturnType<typeof createQueryEngine>): string {
  return exportMermaid(architectureGraph(query));
}

function architectureGraph(query: ReturnType<typeof createQueryEngine>): SoftwareGraph {
  const relevantTypes = new Set(["Workspace", "Package", "Framework", "Service", "Repository", "Route", "Configuration"]);
  const nodes = query.findNodes().filter((node) => relevantTypes.has(node.type));
  const nodeIds = new Set(nodes.map((node) => node.id));

  return {
    ...query.graph,
    nodes,
    edges: query.graph.edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
  };
}

function reportMermaid(query: ReturnType<typeof createQueryEngine>, target: string): string {
  if (target === "api" || target === "routes" || target === "controllers") {
    const routeIds = new Set(query.routes().map((route) => route.id));
    const controllerIds = new Set(query.findNodes({ type: "Controller" }).map((node) => node.id));
    const edges = query.graph.edges.filter((edge) =>
      routeIds.has(edge.from) ||
      routeIds.has(edge.to) ||
      controllerIds.has(edge.from) ||
      controllerIds.has(edge.to) ||
      ["HANDLES", "AUTHORIZES", "USES", "MOUNTS", "DECLARES", "REGISTERS"].includes(edge.type),
    );
    const nodeIds = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
    const graph: SoftwareGraph = {
      ...query.graph,
      nodes: query.graph.nodes.filter((node) => nodeIds.has(node.id)),
      edges,
    };
    return exportMermaid(graph);
  }

  if (target === "modules" || target === "providers" || target === "framework") {
    const relevantTypes = new Set(["Application", "Framework", "Module", "Controller", "Provider", "Factory", "Service", "Repository"]);
    const nodes = query.graph.nodes.filter((node) => relevantTypes.has(node.type));
    const nodeIds = new Set(nodes.map((node) => node.id));
    const edges = query.graph.edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));
    return exportMermaid({ ...query.graph, nodes, edges });
  }

  if (target === "dependencies") {
    const edges = query.graph.edges.filter((edge) => edge.type === "DEPENDS_ON" || edge.type === "IMPORTS");
    const nodeIds = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
    const graph: SoftwareGraph = {
      ...query.graph,
      nodes: query.graph.nodes.filter((node) => nodeIds.has(node.id)),
      edges,
    };
    return exportMermaid(graph);
  }

  return architectureMermaid(query);
}

function formatQueryResult(operation: string, result: JsonObject, testPaths: readonly string[] | undefined): string {
  return [formatQueryAnswer(operation, result, testPaths), ...formatUnresolvedCalls(result)].join("\n");
}

function formatUnresolvedCalls(result: JsonObject): readonly string[] {
  const report = result.unresolvedCalls as UnresolvedCallReport | undefined;

  if (typeof result.warning === "string") {
    return ["", `Warning: ${result.warning}`];
  }

  if (!report?.warning) {
    return [];
  }

  const hiddenCount = report.total - report.sites.length;
  return [
    "",
    `Warning: ${report.warning}`,
    ...report.sites.map((site) => `  ${site.file}:${site.line} ${site.callee}${site.isTest ? " (test)" : ""}`),
    ...(hiddenCount > 0 ? [`  ... ${hiddenCount} more`] : []),
  ];
}

function formatQueryAnswer(operation: string, result: JsonObject, testPaths: readonly string[] | undefined): string {
  if ("nodes" in result) {
    return ((result.nodes as readonly JsonObject[]) ?? []).map((node) => formatQueryNode(node, testPaths)).join("\n") || "No nodes found";
  }

  if ("callers" in result) {
    return ((result.callers as readonly JsonObject[]) ?? []).map((node) => formatQueryNode(node, testPaths)).join("\n") || "No callers found";
  }

  if ("callees" in result) {
    return ((result.callees as readonly JsonObject[]) ?? []).map((node) => formatQueryNode(node, testPaths)).join("\n") || "No callees found";
  }

  if ("traversal" in result) {
    return formatTrace((result.traversal as JsonObject) as unknown as GraphTraversal);
  }

  if ("related" in result) {
    return ((result.related as readonly JsonObject[]) ?? []).map((node) => formatQueryNode(node, testPaths)).join("\n") || "No related nodes found";
  }

  if ("cycles" in result) {
    return ((result.cycles as readonly string[][]) ?? []).map((cycle) => cycle.join(" -> ")).join("\n") || "No cycles found";
  }

  return `${operation}: ${JSON.stringify(result, null, 2)}`;
}

function formatQueryNode(node: JsonObject, testPaths: readonly string[] | undefined): string {
  const isTest = typeof node.file === "string" && isTestFile(node.file, testPaths);
  return `${node.type} ${node.id}${isTest ? " (test)" : ""}`;
}

function titleCase(value: string): string {
  return value
    .replace(/([A-Z])/g, " $1")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function exportMermaid(graph: SoftwareGraph): string {
  const lines = ["graph TD"];
  const nodeNames = new Map(graph.nodes.map((node, index) => [node.id, `n${index}`] as const));

  for (const node of graph.nodes) {
    lines.push(`  ${nodeNames.get(node.id)}["${escapeMermaid(`${node.name}\\n${node.type}`)}"]`);
  }

  for (const edge of graph.edges) {
    lines.push(`  ${nodeNames.get(edge.from)} -->|"${edge.type}"| ${nodeNames.get(edge.to)}`);
  }

  return lines.join("\n");
}

function exportTraversalMermaid(trace: GraphTraversal): string {
  const lines = ["graph TD"];

  for (const node of trace.nodes) {
    lines.push(`  "${escapeMermaid(node.id)}"["${escapeMermaid(`${node.name}\\n${node.type}`)}"]`);
  }

  for (const edge of trace.edges) {
    lines.push(`  "${escapeMermaid(edge.from)}" -->|"${edge.type}"| "${escapeMermaid(edge.to)}"`);
  }

  return lines.join("\n");
}

function exportDot(graph: SoftwareGraph): string {
  return [
    "digraph SoftwareGraph {",
    ...graph.nodes.map((node) => `  "${escapeDot(node.id)}" [label="${escapeDot(`${node.name}\\n${node.type}`)}"];`),
    ...graph.edges.map((edge) => `  "${escapeDot(edge.from)}" -> "${escapeDot(edge.to)}" [label="${edge.type}"];`),
    "}",
  ].join("\n");
}

function exportGraphML(graph: SoftwareGraph): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
    '  <graph edgedefault="directed">',
    ...graph.nodes.map((node) => `    <node id="${escapeXml(node.id)}"><data key="label">${escapeXml(node.name)}</data><data key="type">${node.type}</data></node>`),
    ...graph.edges.map((edge) => `    <edge id="${escapeXml(edge.id)}" source="${escapeXml(edge.from)}" target="${escapeXml(edge.to)}"><data key="type">${edge.type}</data></edge>`),
    "  </graph>",
    "</graphml>",
  ].join("\n");
}

function formatCountRecord(record: Record<string, number>): string {
  const summary = Object.entries(record)
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([key, value]) => `${key} ${value}`)
    .join(", ");

  return summary ? ` (${summary})` : "";
}

function escapeMermaid(value: string): string {
  return value.replace(/"/g, "'");
}

function escapeDot(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function parseCli(args: readonly string[]): ParsedCli {
  const [command = "help", ...rest] = args;
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];

    if (!arg) {
      continue;
    }

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const key = arg.slice(2);
    const next = rest[index + 1];

    if (next && !next.startsWith("--") && !BOOLEAN_FLAGS.has(key)) {
      flags.set(key, next);
      index += 1;
    } else {
      flags.set(key, true);
    }
  }

  return {
    command,
    positional,
    flags,
  };
}

function flagString(cli: ParsedCli, name: string, fallback: string): string {
  const value = cli.flags.get(name);
  return typeof value === "string" ? value : fallback;
}

function flagNumber(cli: ParsedCli, name: string, fallback: number): number {
  const value = Number(flagString(cli, name, String(fallback)));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function flagBoolean(cli: ParsedCli, name: string): boolean {
  return cli.flags.get(name) === true;
}

function createBuildProgressListener(cli: ParsedCli): CompilerProgressListener | undefined {
  if (!flagBoolean(cli, "progress") || flagBoolean(cli, "json")) {
    return undefined;
  }

  return (event) => {
    if (event.phase === "started") {
      return;
    }
    const duration = event.durationMs === undefined ? "" : ` (${event.durationMs.toFixed(2)}ms)`;
    logger.info(`[${event.completedStages}/${event.totalStages}] ${event.stage}: ${event.phase}${duration}`);
  };
}

function serializeCompilerCache(cache: CompilerCacheView): Record<string, unknown> {
  return {
    compatible: cache.compatible,
    hit: cache.hit,
    reason: cache.reason,
    sourceFingerprint: cache.sourceFingerprint,
    previousGraphHash: cache.previousGraphHash,
    invalidation: cache.invalidation,
  };
}

function rootFromCli(
  cli: ParsedCli,
  options: { readonly positional?: boolean | undefined } = {},
): string {
  const fallback = options.positional === false ? process.cwd() : cli.positional[0] ?? process.cwd();
  return flagString(cli, "root", fallback);
}

function formatCounts(values: readonly string[]): string {
  const counts = new Map<string, number>();

  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  const summary = [...counts.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([value, count]) => `${value} ${count}`)
    .join(", ");

  return summary ? ` (${summary})` : "";
}

function formatLanguageInventory(entry: LanguageInventory): string {
  const supportLabel = entry.isSupported ? "supported" : "not supported";
  const manifest = entry.manifest ? `, manifest ${entry.manifest}` : "";
  return `${entry.language}: ${entry.files} files, ${supportLabel}${manifest}`;
}

function isDoctorPassing(checks: readonly DoctorCheck[]): boolean {
  return checks.every((check) => check.ok || check.severity === "warning");
}

function doctorRecommendations(checks: readonly DoctorCheck[], support: LanguageSupport): readonly string[] {
  const recommendations: string[] = [];
  const byName = new Map(checks.map((check) => [check.name, check]));

  if (byName.get("package.json")?.ok === false) {
    recommendations.push("Add a package.json at the repository root or run ontoly from the project directory.");
  }

  if (support === "none") {
    recommendations.push("Add TypeScript, JavaScript, Python or Go source files before building a Software Graph.");
  }

  if (byName.get("graph artifacts")?.ok === false) {
    recommendations.push("Run ontoly build . to generate ontoly-output/SoftwareGraph.json.");
  }

  if (byName.get("graph freshness")?.ok === false) {
    recommendations.push("Run ontoly build . to rebuild the Software Graph from the current sources.");
  }

  if (recommendations.length === 0) {
    recommendations.push("Repository is ready. Run ontoly build . and ontoly coverage . next.");
  }

  return recommendations;
}

function toJsonObject(value: unknown): JsonObject | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as JsonObject;
  }

  return undefined;
}

function createCliLogger(cli: ParsedCli): CliLogger {
  const json = flagBoolean(cli, "log-json");
  const debugEnabled = flagBoolean(cli, "debug") || flagBoolean(cli, "verbose");
  const traceEnabled = flagBoolean(cli, "trace");
  const colorEnabled = !flagBoolean(cli, "no-color") && !process.env.NO_COLOR;

  const emit = (level: CliLogLevel, message: string, stream: NodeJS.WriteStream): void => {
    if (json) {
      stream.write(`${JSON.stringify({
        level,
        message,
        timestamp: new Date().toISOString(),
      })}\n`);
      return;
    }

    stream.write(`${formatLogPrefix(level, colorEnabled)} ${message}\n`);
  };

  return {
    write: (message = "") => {
      process.stdout.write(`${message}\n`);
    },
    info: (message) => emit("info", message, process.stdout),
    success: (message) => emit("success", message, process.stdout),
    warning: (message) => emit("warning", message, process.stderr),
    error: (message) => emit("error", message, process.stderr),
    debug: (message) => {
      if (debugEnabled) emit("debug", message, process.stderr);
    },
    trace: (message) => {
      if (traceEnabled) emit("trace", message, process.stderr);
    },
  };
}

function formatLogPrefix(level: CliLogLevel, colorEnabled: boolean): string {
  const labels: Record<CliLogLevel, string> = {
    info: "info",
    success: "success",
    warning: "warning",
    error: "error",
    debug: "debug",
    trace: "trace",
  };
  const colors: Record<CliLogLevel, string> = {
    info: "36",
    success: "32",
    warning: "33",
    error: "31",
    debug: "35",
    trace: "90",
  };
  const label = labels[level].padEnd(7);
  return colorEnabled ? `\u001b[${colors[level]}m${label}\u001b[0m` : label;
}

function formatCliError(error: unknown): string {
  if (error instanceof OntolyCliError) {
    return [
      error.code,
      "",
      error.message,
      error.suggestion ? ["", "Suggestion:", error.suggestion].join("\n") : "",
      error.docs ? ["", "Documentation:", error.docs].join("\n") : "",
      error.cause ? ["", "Cause:", formatErrorCause(error.cause)].join("\n") : "",
    ].filter(Boolean).join("\n");
  }

  if (error instanceof HistoryIndexingError) {
    return [
      error.code,
      "",
      error.message,
      "",
      "Reason:",
      error.reason,
      "",
      "Suggestion:",
      "Run the command again after reducing repository history scope, or upgrade to a release with streaming Git history indexing when available.",
      "",
      "Documentation:",
      "docs/repository-intelligence.md",
    ].join("\n");
  }

  if (error instanceof Error) {
    return [
      "ONTOLY0000",
      "",
      error.message,
      "",
      "Suggestion:",
      "Run the command again with --debug. If the issue persists, include the command output in a bug report.",
    ].join("\n");
  }

  return String(error);
}

function serializeCliError(error: unknown): JsonObject {
  if (error instanceof OntolyCliError) {
    return {
      code: error.code,
      message: error.message,
      suggestion: error.suggestion,
      docs: error.docs,
      cause: error.cause === undefined ? undefined : formatErrorCause(error.cause),
      ...error.details,
    };
  }

  return {
    code: error instanceof HistoryIndexingError ? error.code : "ONTOLY0000",
    message: formatErrorCause(error),
  };
}

function formatErrorCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function printCommandHelp(command: string): void {
  const help = commandHelp()[command];
  if (!help) {
    throw new OntolyCliError({
      code: "ONTOLY0002",
      message: `No help entry exists for command "${command}".`,
      suggestion: "Run ontoly --help to see the command list.",
      docs: "docs/cli.md",
    });
  }

  logger.write(renderCommandHelp(help));
}

function printVersion(cli: ParsedCli): void {
  const version = cliVersion();
  if (flagBoolean(cli, "json")) {
    writeJsonOutput({ name: "@0xsarwagya/ontoly-cli", version });
    return;
  }

  logger.write(`ontoly ${version}`);
}

function cliVersion(): string {
  try {
    const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { readonly version?: string };
    return manifest.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

interface CommandHelp {
  readonly title: string;
  readonly usage: readonly string[];
  readonly description: string;
  readonly options?: readonly string[] | undefined;
  readonly examples: readonly string[];
}

function commandHelp(): Record<string, CommandHelp> {
  return {
    init: {
      title: "ontoly init",
      description: "Create the local Ontoly artifact directory and default config.",
      usage: ["ontoly init [root] [--root path]"],
      options: ["--root path    Repository root."],
      examples: ["ontoly init", "ontoly init packages/api"],
    },
    build: {
      title: "ontoly build",
      description: "Compile a repository into a deterministic Software Graph.",
      usage: ["ontoly build [root] [--root path] [--remote git_repo] [--output ontoly-output] [--bundle] [--json]"],
      options: [
        "--remote git_repo   Clone and build a remote git repository.",
        "--output path        Artifact directory. Default: ontoly-output.",
        "--bundle             Also write a rich ontoly-output bundle when using another --output path.",
        "--bundle-output path Rich output directory. Default: ontoly-output.",
        "--no-html            Skip HTML files in the rich output bundle.",
        "--no-cache           Disable the incremental compiler snapshot.",
        "--progress           Print compiler stage progress.",
        "--workers n          Bounded concurrency for independent compiler work.",
        "--no-prompt          Use the current directory when no root is provided.",
        "--yes                Accept prompt defaults for automation.",
        "--json               Print a machine-readable summary.",
        "--debug              Print debug logs.",
      ],
      examples: [
        "ontoly build .",
        "ontoly build --remote https://github.com/0xsarwagya/ontoly.git",
        "ontoly build examples/basic --output .ontoly",
        "ontoly build . --output .ontoly --bundle",
        "ontoly build . --json",
      ],
    },
    output: {
      title: "ontoly output",
      description: "Compile a repository into a rich ontoly-output folder with JSON reports, communities, and HTML explorers.",
      usage: ["ontoly output [root] [--remote git_repo] [--output ontoly-output] [--json]"],
      options: [
        "--remote git_repo Clone and compile a remote git repository.",
        "--output path   Output bundle directory. Default: ontoly-output.",
        "--no-html       Skip html/graph.html and html/architecture.html.",
        "--no-semantic   Skip semantic-model.json.",
        "--max-nodes n   Maximum nodes for HTML graph output. Default: 2500.",
        "--max-edges n   Maximum edges for HTML graph output. Default: 5000.",
        "--no-cache      Disable the incremental compiler snapshot.",
        "--progress      Print compiler stage progress.",
        "--workers n     Bounded concurrency for independent compiler work.",
        "--no-prompt     Use the current directory when no root is provided.",
        "--yes           Accept prompt defaults for automation.",
        "--json          Print JSON summary.",
      ],
      examples: [
        "ontoly output .",
        "ontoly output --remote https://github.com/0xsarwagya/ontoly.git",
        "ontoly output examples/basic",
        "ontoly output . --output ontoly-output --json",
      ],
    },
    analyze: {
      title: "ontoly analyze",
      description: "Write the TypeScript Semantic Model without requiring graph consumers.",
      usage: ["ontoly analyze [root] [--output .ontoly] [--json]"],
      options: ["--output path  Artifact directory.", "--json         Print JSON summary."],
      examples: ["ontoly analyze .", "ontoly analyze examples/basic --json"],
    },
    semantic: {
      title: "ontoly semantic",
      description: "Read or create the TypeScript Semantic Model and print a summary or JSON.",
      usage: ["ontoly semantic [root] [--format summary|json] [--json]"],
      options: ["--format kind  summary or json.", "--json         Alias for --format json."],
      examples: ["ontoly semantic", "ontoly semantic . --format json"],
    },
    semantics: {
      title: "ontoly semantics",
      description: "Build, inspect, or validate the deterministic Semantics enhancer artifact.",
      usage: ["ontoly semantics <build|inspect|validate> [root-or-query] [--root path] [--output .ontoly] [--json]"],
      options: [
        "--root path    Repository root.",
        "--output path  Artifact directory. Default: .ontoly.",
        "--query text   Query to inspect against the Semantics artifact.",
        "--no-cache     Recompute instead of using enhancer cache.",
        "--json         Print JSON.",
        "--ci           Fail validation when errors exist.",
      ],
      examples: [
        "ontoly semantics build .",
        "ontoly semantics inspect",
        "ontoly semantics inspect \"sleep duration thresholds\" --json",
        "ontoly semantics validate --ci",
      ],
    },
    frameworks: {
      title: "ontoly frameworks",
      description: "Detect framework evidence from the semantic model and graph.",
      usage: ["ontoly frameworks [root] [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly frameworks", "ontoly frameworks examples/basic --json"],
    },
    watch: {
      title: "ontoly watch",
      description: "Watch a repository and rebuild its graph when files change.",
      usage: ["ontoly watch [root] [--root path]"],
      options: ["--root path    Repository root."],
      examples: ["ontoly watch .", "ontoly watch apps/api"],
    },
    inspect: {
      title: "ontoly inspect",
      description: "Inspect a file, node id, or symbol name in the Software Graph.",
      usage: ["ontoly inspect [file-or-node] [--root path] [--json]"],
      options: ["--root path    Repository root.", "--json         Print JSON."],
      examples: ["ontoly inspect src/auth.service.ts", "ontoly inspect AuthService", "ontoly inspect fn:src/auth.ts:login --json"],
    },
    trace: {
      title: "ontoly trace",
      description: "Trace graph relationships from a node.",
      usage: ["ontoly trace <node-id-or-name> [--depth 3] [--format mermaid] [--json]"],
      options: ["--depth n      Traversal depth.", "--format mermaid  Render a Mermaid graph.", "--json         Print JSON."],
      examples: ["ontoly trace AuthController.login", "ontoly trace fn:src/auth.ts:login --depth 4", "ontoly trace AuthService --format mermaid"],
    },
    graph: {
      title: "ontoly graph",
      description: "Print or export the current Software Graph.",
      usage: ["ontoly graph [root] [--format summary|json|mermaid|dot|graphml|html]"],
      options: ["--format kind  summary, json, mermaid, dot, graphml, or html.", "--json         Alias for --format json."],
      examples: ["ontoly graph .", "ontoly graph --format mermaid", "ontoly graph --format html > graph.html", "ontoly graph --json"],
    },
    stats: {
      title: "ontoly stats",
      description: "Print graph statistics from the query engine.",
      usage: ["ontoly stats [root] [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly stats", "ontoly stats . --json"],
    },
    architecture: {
      title: "ontoly architecture",
      description: "Print an architecture summary from graph entities.",
      usage: ["ontoly architecture [root] [--format mermaid|html] [--json]"],
      options: [
        "--format kind  mermaid or html.",
        "--max-nodes n  Maximum nodes for HTML output. Default: 1200.",
        "--max-edges n  Maximum edges for HTML output. Default: 2400.",
        "--json         Print JSON.",
      ],
      examples: ["ontoly architecture", "ontoly architecture --format mermaid", "ontoly architecture --format html > architecture.html"],
    },
    explain: {
      title: "ontoly explain",
      description: "Explain repository architecture or feature touchpoints using the Semantic Capability Engine.",
      usage: ["ontoly explain [query] [--root path] [--depth 3] [--json]"],
      options: ["--root path    Repository root.", "--depth n      Expansion depth.", "--json         Print JSON."],
      examples: ["ontoly explain", "ontoly explain AuthService", "ontoly explain \"login threshold\" --json"],
    },
    impact: {
      title: "ontoly impact",
      description: "Analyze deterministic blast radius for a node id or search query.",
      usage: ["ontoly impact <node-id-or-query> [--root path] [--mode direct|local|feature|semantic|blast-radius] [--depth 4] [--json]"],
      options: [
        "--root path    Repository root.",
        "--mode kind    Scope: direct, local, feature, semantic, or blast-radius.",
        "--depth n      Override expansion depth.",
        "--json         Print JSON.",
      ],
      examples: ["ontoly impact AuthService", "ontoly impact fn:src/auth.ts:login --mode local", "ontoly impact UserRepository --mode blast-radius --json"],
    },
    evidence: {
      title: "ontoly evidence",
      description: "Generate a compact deterministic Evidence Pack for agent workflows.",
      usage: ["ontoly evidence <query> [--root path] [--limit 12] [--json]"],
      options: ["--root path    Repository root.", "--limit n      Maximum entities, clamped to 5-20.", "--json         Print JSON."],
      examples: ["ontoly evidence AuthService", "ontoly evidence \"remove PlanDefinition\" --json"],
    },
    "implementation-plan": {
      title: "ontoly implementation-plan",
      description: "Generate a graph-backed implementation plan for a task without AI reasoning.",
      usage: ["ontoly implementation-plan <task> [--root path] [--max-time-ms 2000] [--max-nodes 80] [--max-edges 160] [--max-depth 3] [--json]"],
      options: ["--root path       Repository root.", "--depth n         Expansion depth alias for --max-depth.", "--budget n        Node budget alias for --max-nodes.", "--timeout-ms n    Time budget alias for --max-time-ms.", "--max-time-ms n   Execution time budget.", "--max-nodes n     Traversal node budget, clamped to 1-250.", "--max-edges n     Traversal edge budget, clamped to 1-1000.", "--max-depth n     Traversal depth budget, clamped to 0-8.", "--max-evidence n  Evidence item budget, clamped to 1-50.", "--json            Print JSON."],
      examples: ["ontoly implementation-plan \"add login threshold\"", "ontoly implementation-plan \"remove PlanDefinition\" --max-nodes 40 --json"],
    },
    profile: {
      title: "ontoly profile",
      description: "Profile bounded capability execution and report stage status, traversal counts, and known hotspots.",
      usage: ["ontoly profile <implementation-plan|evidence|impact> <target> [--root path] [--json]"],
      options: ["--root path       Repository root.", "--max-time-ms n  Execution time budget.", "--max-nodes n    Traversal node budget.", "--max-edges n    Traversal edge budget.", "--json           Print JSON."],
      examples: ["ontoly profile implementation-plan \"add login threshold\"", "ontoly profile evidence \"sleep duration thresholds\" --json"],
    },
    version: {
      title: "ontoly version",
      description: "Print the installed Ontoly CLI version.",
      usage: ["ontoly version [--json]", "ontoly --version", "ontoly -v"],
      options: ["--json         Print JSON."],
      examples: ["ontoly --version", "ontoly version --json"],
    },
    history: {
      title: "ontoly history",
      description: "Build, inspect, validate, and query deterministic repository history intelligence.",
      usage: [
        "ontoly history build [root] [--output .ontoly] [--json]",
        "ontoly history inspect [query] [--root path] [--json]",
        "ontoly history validate [root] [--ci] [--json]",
        "ontoly history feature <query> [--root path] [--limit 10] [--json]",
      ],
      options: [
        "--root path    Repository root.",
        "--output path  Artifact directory. Default: .ontoly.",
        "--limit n      Maximum results. Default: 10.",
        "--query text   Query text for inspect or feature.",
        "--no-cache     Recompute instead of using enhancer cache.",
        "--ci           Fail validation when errors exist.",
        "--json         Print JSON.",
      ],
      examples: [
        "ontoly history build .",
        "ontoly history inspect AuthService",
        "ontoly history feature authentication --json",
        "ontoly history validate --ci",
      ],
    },
    ownership: {
      title: "ontoly ownership",
      description: "Find likely owners for a feature or graph node.",
      usage: ["ontoly ownership <query> [--root path] [--depth 3] [--json]"],
      options: ["--root path    Repository root.", "--depth n      Expansion depth.", "--json         Print JSON."],
      examples: ["ontoly ownership auth", "ontoly ownership PlanDefinition --json"],
    },
    hotspots: {
      title: "ontoly hotspots",
      description: "List high-churn and high-modification graph nodes from repository history.",
      usage: ["ontoly hotspots [--root path] [--limit 10] [--json]"],
      options: ["--root path    Repository root.", "--limit n      Maximum hotspot nodes. Default: 10.", "--json         Print JSON."],
      examples: ["ontoly hotspots", "ontoly hotspots --limit 20 --json"],
    },
    churn: {
      title: "ontoly churn",
      description: "List graph nodes ranked by Git churn.",
      usage: ["ontoly churn [--root path] [--limit 10] [--json]"],
      options: ["--root path    Repository root.", "--limit n      Maximum churn nodes. Default: 10.", "--json         Print JSON."],
      examples: ["ontoly churn", "ontoly churn --limit 20 --json"],
    },
    cochanges: {
      title: "ontoly cochanges",
      description: "Find files and graph nodes that commonly change together with a target.",
      usage: ["ontoly cochanges <query> [--root path] [--limit 10] [--json]"],
      options: ["--root path    Repository root.", "--limit n      Maximum relationships. Default: 10.", "--json         Print JSON."],
      examples: ["ontoly cochanges AuthService", "ontoly cochanges \"sleep thresholds\" --json"],
    },
    stability: {
      title: "ontoly stability",
      description: "Return hotspot, churn, and stability scores for a feature or graph node.",
      usage: ["ontoly stability <query> [--root path] [--json]"],
      options: ["--root path    Repository root.", "--json         Print JSON."],
      examples: ["ontoly stability AuthService", "ontoly stability PlanDefinition --json"],
    },
    health: {
      title: "ontoly health",
      description: "Summarize repository health from diagnostics, cycles, and orphan graph regions.",
      usage: ["ontoly health [root] [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly health", "ontoly health examples/basic --json"],
    },
    "repository-summary": {
      title: "ontoly repository-summary",
      description: "Print a deterministic repository summary from Software Graph statistics.",
      usage: ["ontoly repository-summary [root] [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly repository-summary", "ontoly repository-summary examples/basic --json"],
    },
    risk: {
      title: "ontoly risk",
      description: "Identify structural risk around a repository or target node.",
      usage: ["ontoly risk [query] [--root path] [--depth 4] [--json]"],
      options: ["--root path    Repository root.", "--depth n      Expansion depth.", "--json         Print JSON."],
      examples: ["ontoly risk", "ontoly risk AuthService", "ontoly risk PlanDefinition --json"],
    },
    "request-trace": {
      title: "ontoly request-trace",
      description: "Trace a route through handler and call relationships.",
      usage: ["ontoly request-trace <route> [--root path] [--depth 5] [--json]"],
      options: ["--root path    Repository root.", "--depth n      Expansion depth.", "--json         Print JSON."],
      examples: ["ontoly request-trace \"POST /login\"", "ontoly request-trace route:POST:/login --json"],
    },
    evaluate: {
      title: "ontoly evaluate",
      description: "Run deterministic semantic evaluation questions against validation artifacts.",
      usage: ["ontoly evaluate [repository] [--json] [--ci] [--refresh]"],
      options: ["--ci          Fail on semantic regression.", "--refresh     Rebuild validation artifacts before scoring.", "--json        Print JSON."],
      examples: ["ontoly evaluate", "ontoly evaluate --ci"],
    },
    validate: {
      title: "ontoly validate",
      description: "Run the permanent validation lab and release gates.",
      usage: ["ontoly validate [all|repository|framework] [--json] [--ci] [--clone] [--install]"],
      options: ["--ci          Fail on release-gate failure.", "--clone       Clone remote corpus entries.", "--install     Install dependencies for validation-owned clones.", "--json        Print JSON."],
      examples: ["ontoly validate all", "ontoly validate express", "ontoly validate nextjs --clone"],
    },
    coverage: {
      title: "ontoly coverage",
      description: "Analyze graph coverage, trust, quality diagnostics, and recommendations.",
      usage: ["ontoly coverage [root] [--format human|markdown|json] [--json]"],
      options: ["--format kind  Output format.", "--json         Print JSON."],
      examples: ["ontoly coverage .", "ontoly coverage . --format markdown", "ontoly coverage . --json"],
    },
    report: {
      title: "ontoly report",
      description: "Generate graph-native reports for APIs, dependencies, frameworks, and workspace entities.",
      usage: ["ontoly report [summary|api|dependencies|configuration|framework|frameworks|controllers|routes|modules|providers|workspace] [--format markdown|json|mermaid]"],
      options: ["--format kind  markdown, json, or mermaid.", "--json         Alias for --format json."],
      examples: ["ontoly report api", "ontoly report routes", "ontoly report dependencies --json"],
    },
    search: {
      title: "ontoly search",
      description: "Resolve natural software concepts to ranked Software Graph candidates through the Semantic Index.",
      usage: ["ontoly search <concept> [--category concept|symbol|feature|configuration|environment|route|entrypoint|repository] [--limit 10] [--json]"],
      options: [
        "--category kind Search category. Default: concept.",
        "--limit n       Candidate limit. Default: 10.",
        "--root path     Repository root.",
        "--output path   Artifact directory. Default: .ontoly.",
        "--json          Print JSON.",
      ],
      examples: [
        "ontoly search authentication",
        "ontoly search \"sleep thresholds\"",
        "ontoly search \"JWT secret\" --category configuration --json",
      ],
    },
    find: {
      title: "ontoly find",
      description: "Find a symbol, acronym, feature term, configuration name, or repository concept using intent resolution.",
      usage: ["ontoly find <concept> [--category kind] [--limit 10] [--json]"],
      options: ["--category kind Search category.", "--limit n       Candidate limit.", "--json          Print JSON."],
      examples: ["ontoly find JWT", "ontoly find PlanDefinition", "ontoly find AuthService --category symbol"],
    },
    locate: {
      title: "ontoly locate",
      description: "Locate feature-level graph touchpoints such as routes, controllers, services, modules, and operations.",
      usage: ["ontoly locate <feature> [--category kind] [--limit 10] [--json]"],
      options: ["--category kind Search category. Default: feature.", "--limit n       Candidate limit.", "--json          Print JSON."],
      examples: ["ontoly locate notifications", "ontoly locate \"patient averages\" --json"],
    },
    query: {
      title: "ontoly query",
      description: "Run deterministic query-engine operations against the graph.",
      usage: ["ontoly query <find|callers|callees|dependencies|dependents|related|impact|routes|frameworks|configuration|cycles> [target] [--json]"],
      options: ["--depth n      Traversal depth for dependency operations.", "--json         Print JSON."],
      examples: [
        "ontoly query find AuthService",
        "ontoly query impact \"Plan Definition Resource\" --json",
        "ontoly query callers UserService.load",
        "ontoly query routes --json",
      ],
    },
    leaderboard: {
      title: "ontoly leaderboard",
      description: "Print the latest semantic evaluation leaderboard.",
      usage: ["ontoly leaderboard [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly leaderboard", "ontoly leaderboard --json"],
    },
    benchmark: {
      title: "ontoly benchmark",
      description: "Benchmark graph builds, semantic evaluation, or the performance lab.",
      usage: ["ontoly benchmark [root] [--runs 3]", "ontoly benchmark semantic", "ontoly benchmark performance"],
      options: ["--runs n      Number of graph build runs.", "--json        Print JSON when supported."],
      examples: ["ontoly benchmark .", "ontoly benchmark semantic", "ontoly benchmark performance"],
    },
    diff: {
      title: "ontoly diff",
      description: "Compare two Software Graph JSON artifacts.",
      usage: ["ontoly diff <old.graph> <new.graph> [--json] [--output path]"],
      options: ["--json         Print JSON.", "--output path  Write the diff to a file."],
      examples: ["ontoly diff old.graph new.graph", "ontoly diff before.json after.json --json"],
    },
    export: {
      title: "ontoly export",
      description: "Write the Software Graph JSON to a chosen path.",
      usage: ["ontoly export [path]"],
      options: ["--root path    Repository root."],
      examples: ["ontoly export software-graph.json", "ontoly export /tmp/graph.json"],
    },
    mcp: {
      title: "ontoly mcp",
      description: "Start the structured MCP runtime over the Software Graph.",
      usage: ["ontoly mcp [--list]"],
      options: ["--list         Print supported capabilities instead of starting the runtime."],
      examples: ["ontoly mcp --list", "ontoly mcp"],
    },
    skills: {
      title: "ontoly skills",
      description: "List, validate, and diagnose portable Ontoly Agent Skills.",
      usage: [
        "ontoly skills list [--json]",
        "ontoly skills validate [--json] [--ci] [--global | --output path]",
        "ontoly skills doctor [--json] [--ci]",
      ],
      options: [
        "--json         Print JSON.",
        "--ci           Fail on validation failure.",
        "--global       Validate skills installed in ~/.claude/skills, ~/.agents/skills, and ~/.codex/skills.",
        "--output path  Write validation reports to path. Default: no reports.",
      ],
      examples: ["ontoly skills list", "ontoly skills validate", "ontoly skills validate --global", "ontoly skills doctor --json"],
    },
    enhancer: {
      title: "ontoly enhancer",
      description: "List, inspect, run, validate, and visualize deterministic graph artifact enhancers.",
      usage: [
        "ontoly enhancer list [--json]",
        "ontoly enhancer inspect <id>",
        "ontoly enhancer run <id|artifact|all> [root] [--json] [--no-cache] [--no-parallel]",
        "ontoly enhancer graph [--format mermaid|dot|json]",
        "ontoly enhancer doctor [root] [--json] [--ci]",
        "ontoly enhancer validate [root] [--json] [--ci]",
      ],
      options: [
        "--format kind   mermaid, dot, or json for enhancer graph.",
        "--output path   Artifact directory. Default: .ontoly.",
        "--no-cache      Disable incremental cache reads for run.",
        "--no-parallel   Execute compatible enhancers serially.",
        "--json          Print JSON.",
        "--ci            Fail validation on errors.",
      ],
      examples: [
        "ontoly enhancer list",
        "ontoly enhancer inspect semantic-index",
        "ontoly enhancer run semantic-index .",
        "ontoly enhancer run MarkdownDocs .",
        "ontoly enhancer graph --format mermaid",
        "ontoly enhancer validate --ci",
      ],
    },
    doctor: {
      title: "ontoly doctor",
      description: "Check repository readiness, grade language support and print actionable recommendations.",
      usage: ["ontoly doctor [root] [--json]"],
      options: ["--json         Print JSON."],
      examples: ["ontoly doctor", "ontoly doctor examples/basic --json"],
    },
  };
}

function renderCommandHelp(help: CommandHelp): string {
  return [
    help.title,
    "",
    help.description,
    "",
    "Usage:",
    ...help.usage.map((line) => `  ${line}`),
    "",
    ...(help.options?.length ? ["Options:", ...help.options.map((line) => `  ${line}`), ""] : []),
    "Examples:",
    ...help.examples.map((line) => `  ${line}`),
  ].join("\n");
}

function printHelp(): void {
  logger.write(`Ontoly

Software intelligence for JavaScript, TypeScript, Python, and Go. Ontoly builds deterministic Software Graphs.

Usage:
  ontoly --version
  ontoly version [--json]
  ontoly init [root] [--root path]
  ontoly build [root] [--root path] [--remote git_repo] [--output ontoly-output] [--bundle]
  ontoly output [root] [--root path] [--remote git_repo] [--output ontoly-output]
  ontoly analyze [root] [--root path] [--output .ontoly] [--json]
  ontoly semantic [root] [--root path] [--format summary|json]
  ontoly semantics <build|inspect|validate> [root-or-query] [--root path] [--json]
  ontoly frameworks [root] [--root path] [--json]
  ontoly watch [root] [--root path]
  ontoly inspect [file-or-node] [--root path] [--json]
  ontoly trace <node-id-or-name> [--depth 3] [--format mermaid] [--json]
  ontoly stats [root] [--root path] [--json]
  ontoly architecture [root] [--root path] [--format mermaid|html] [--json]
  ontoly explain [query] [--root path] [--depth 3] [--json]
  ontoly impact <node-id-or-query> [--root path] [--mode direct|local|feature|semantic|blast-radius] [--json]
  ontoly evidence <query> [--root path] [--limit 12] [--json]
  ontoly implementation-plan <task> [--root path] [--max-time-ms 2000] [--max-nodes 80] [--max-edges 160] [--max-depth 3] [--json]
  ontoly profile <implementation-plan|evidence|impact> <target> [--root path] [--json]
  ontoly history <build|inspect|validate|feature> [root-or-query] [--root path] [--json]
  ontoly ownership <query> [--root path] [--depth 3] [--json]
  ontoly hotspots [--root path] [--limit 10] [--json]
  ontoly churn [--root path] [--limit 10] [--json]
  ontoly cochanges <query> [--root path] [--limit 10] [--json]
  ontoly stability <query> [--root path] [--json]
  ontoly health [root] [--json]
  ontoly repository-summary [root] [--json]
  ontoly risk [query] [--root path] [--depth 4] [--json]
  ontoly request-trace <route> [--root path] [--depth 5] [--json]
  ontoly coverage [root] [--root path] [--format human|markdown|json] [--json]
  ontoly report [summary|api|dependencies|configuration|framework|frameworks|controllers|routes|modules|providers|workspace] [--root path] [--format markdown|json|mermaid]
  ontoly search <concept> [--category kind] [--limit 10] [--json]
  ontoly find <concept> [--category kind] [--limit 10] [--json]
  ontoly locate <feature> [--category kind] [--limit 10] [--json]
  ontoly graph [root] [--root path] [--format summary|json|mermaid|dot|graphml|html]
  ontoly query <find|callers|callees|dependencies|dependents|related|impact|routes|frameworks|configuration|cycles> [target] [--json]
  ontoly doctor [root] [--root path] [--json]
  ontoly export [path]
  ontoly mcp [--list]
  ontoly skills <list|validate|doctor> [--json] [--ci]
  ontoly enhancer <list|inspect|run|graph|doctor|validate> [--json]
  ontoly validate [all|repository|framework] [--json] [--ci] [--clone] [--install]
  ontoly evaluate [repository] [--json] [--ci] [--refresh]
  ontoly leaderboard [--json]
  ontoly diff <old.graph> <new.graph> [--json] [--output path]
  ontoly benchmark [root] [--runs 3]
  ontoly benchmark semantic [--json] [--refresh]
  ontoly benchmark performance [--json]

Examples:
  ontoly --version
  ontoly build .
  ontoly build --remote https://github.com/0xsarwagya/ontoly.git
  ontoly output .
  ontoly build . --bundle
  ontoly analyze .
  ontoly semantic
  ontoly semantics build .
  ontoly semantics inspect "sleep duration thresholds" --json
  ontoly frameworks
  ontoly stats
  ontoly inspect src/service.ts
  ontoly trace fn:src/index.ts:main
  ontoly graph --format mermaid
  ontoly graph --format html > graph.html
  ontoly architecture
  ontoly architecture --format html > architecture.html
  ontoly explain AuthService
  ontoly impact UserRepository --mode local --json
  ontoly evidence "remove PlanDefinition"
  ontoly implementation-plan "remove PlanDefinition support" --max-nodes 80
  ontoly profile implementation-plan "remove PlanDefinition support"
  ontoly history build .
  ontoly history inspect AuthService
  ontoly hotspots
  ontoly cochanges AuthService
  ontoly stability AuthService
  ontoly request-trace "POST /login"
  ontoly coverage
  ontoly report api
  ontoly report routes
  ontoly report dependencies
  ontoly report configuration
  ontoly search authentication
  ontoly find JWT
  ontoly locate notifications
  ontoly query callers UserService.load
  ontoly skills list
  ontoly skills validate
  ontoly skills validate --global
  ontoly skills doctor
  ontoly enhancer list
  ontoly enhancer graph --format mermaid
  ontoly enhancer run semantic-index .
  ontoly validate all
  ontoly validate express
  ontoly validate nextjs
  ontoly validate react
  ontoly evaluate
  ontoly leaderboard
  ontoly diff old.graph new.graph
  ontoly benchmark semantic
  ontoly benchmark performance

Logging:
  --verbose      Enable debug logs.
  --debug        Enable debug logs.
  --trace        Enable trace logs.
  --log-json     Emit structured JSON logs for log messages.
  --no-color     Disable ANSI colors.

Help:
  ontoly <command> --help
`);
}

export {
  OntolyCliError,
  createBoundedEvidencePack,
  commandHelp,
  executeQueryOperation,
  formatCliError,
  formatLogPrefix,
  formatQueryResult,
  isDoctorPassing,
  parseCli,
  renderCommandHelp,
  shouldPromptForRepositoryRoot,
};
