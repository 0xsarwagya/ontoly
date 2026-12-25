import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";
import {
  addCallSiteSummaries,
  compareCodeUnits,
  createDiagnosticId,
  createNodeId,
  normalizePath,
  stableHash,
  stableHashValue,
  stableStringify,
  findCalledName,
  type CallResolution,
  type CallSite,
  type DiagnosticSeverity,
  type JsonObject,
  type NodeType,
  type RelationshipType,
  type SoftwareGraphDiagnostic,
  type SourceSpan,
} from "@0xsarwagya/ontoly-core";
import { packageNameFromSpecifier, WorkspacePackages } from "./workspace-packages";

export const TYPESCRIPT_SEMANTIC_MODEL_VERSION = "1.0.0";
export const TYPESCRIPT_ANALYZER_NAME = "typescript";
export const TYPESCRIPT_ANALYZER_VERSION = ts.version;

export interface AnalyzeTypeScriptProjectInput {
  readonly root: string;
  readonly files?: readonly string[] | undefined;
  readonly compilerOptions?: ts.CompilerOptions | undefined;
  /**
   * Optional TypeScript compiler host. When provided, the program is built
   * against this host instead of the default filesystem host, and on-disk
   * `tsconfig.json` discovery is skipped. Used for zero-disk (in-memory) builds.
   */
  readonly host?: ts.CompilerHost | undefined;
  /** Reuse TypeScript's incremental builder in long-lived filesystem processes. */
  readonly incremental?: boolean | undefined;
}

export interface TypeScriptProject {
  readonly version: string;
  readonly root: string;
  readonly compilerVersion: string;
  readonly files: readonly TypeScriptSourceFile[];
  readonly sourceFiles: readonly TypeScriptSourceFile[];
  readonly symbols: readonly TypeScriptSymbol[];
  readonly classes: readonly TypeScriptClass[];
  readonly interfaces: readonly TypeScriptInterface[];
  readonly functions: readonly TypeScriptFunction[];
  readonly methods: readonly TypeScriptMethod[];
  readonly variables: readonly TypeScriptVariable[];
  readonly enums: readonly TypeScriptEnum[];
  readonly namespaces: readonly TypeScriptNamespace[];
  readonly imports: readonly TypeScriptImport[];
  readonly exports: readonly TypeScriptExport[];
  readonly calls: readonly TypeScriptCall[];
  readonly decorators: readonly TypeScriptDecorator[];
  readonly types: readonly TypeScriptTypeReference[];
  readonly heritage: readonly TypeScriptHeritage[];
  readonly constructors: readonly TypeScriptConstructor[];
  readonly creates: readonly TypeScriptCreateExpression[];
  readonly throws: readonly TypeScriptThrowExpression[];
  readonly environmentAccesses: readonly TypeScriptEnvironmentAccess[];
  readonly diagnostics: readonly SoftwareGraphDiagnostic[];
  readonly metadata: TypeScriptSemanticModelMetadata;
}

export interface TypeScriptSemanticModelMetadata {
  readonly generatedAt: string;
  readonly deterministicHash: string;
  readonly fileCount: number;
  readonly symbolCount: number;
}

export interface TypeScriptSourceFile {
  readonly id: string;
  readonly file: string;
  readonly absoluteFile: string;
  readonly extension: string;
  readonly span: SourceSpan;
}

export interface TypeScriptSymbol {
  readonly id: string;
  readonly kind: NodeType;
  readonly name: string;
  readonly file?: string | undefined;
  readonly span?: SourceSpan | undefined;
  readonly metadata?: JsonObject | undefined;
}

export interface TypeScriptClass {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly decorators: readonly TypeScriptDecorator[];
  readonly typeParameters: number;
  readonly abstract: boolean;
  readonly exported: boolean;
  readonly default: boolean;
}

export interface TypeScriptInterface {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly typeParameters: number;
  readonly exported: boolean;
}

export interface TypeScriptFunction {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly async: boolean;
  readonly generator: boolean;
  readonly parameters: number;
  readonly typeParameters: number;
  readonly exported: boolean;
  readonly default: boolean;
  readonly declarationKind: "assignment" | "function" | "variable";
}

export interface TypeScriptMethod {
  readonly id: string;
  readonly name: string;
  readonly classId: string;
  readonly className: string;
  readonly methodName: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly decorators: readonly TypeScriptDecorator[];
  readonly async: boolean;
  readonly static: boolean;
  readonly abstract: boolean;
  readonly parameters: number;
  readonly typeParameters: number;
}

export interface TypeScriptVariable {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly typeName?: string | undefined;
  readonly initializerText?: string | undefined;
  readonly initializerCalleeName?: string | undefined;
  readonly initializerKind?: string | undefined;
  readonly ownerId: string;
}

export interface TypeScriptEnum {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly exported: boolean;
  readonly const: boolean;
  readonly members: number;
}

export interface TypeScriptNamespace {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly exported: boolean;
  readonly declarationKind: "namespace" | "external-module";
}

export interface TypeScriptDecorator {
  readonly id: string;
  readonly name: string;
  readonly expression: string;
  readonly arguments: readonly TypeScriptExpression[];
  readonly targetId: string;
  readonly targetKind: NodeType | "Parameter";
  readonly file: string;
  readonly span: SourceSpan;
}

export interface TypeScriptExpression {
  readonly text: string;
  readonly kind: string;
  readonly name?: string | undefined;
  readonly literal?: string | undefined;
}

export interface TypeScriptImport {
  readonly id: string;
  readonly file: string;
  readonly moduleId: string;
  readonly specifier: string;
  readonly importKind: "type" | "value";
  readonly defaultBinding?: string | undefined;
  readonly namespaceBinding?: string | undefined;
  readonly namedBindings: readonly TypeScriptImportBinding[];
  readonly sideEffectOnly: boolean;
  readonly targetId: string;
  readonly targetKind: NodeType;
  readonly targetName: string;
  readonly targetFile?: string | undefined;
  readonly unresolved?: boolean | undefined;
  readonly span: SourceSpan;
}

export interface TypeScriptImportBinding {
  readonly localName: string;
  readonly importedName: string;
  readonly typeOnly: boolean;
  readonly targetId?: string | undefined;
}

export interface TypeScriptExport {
  readonly id: string;
  readonly file: string;
  readonly moduleId: string;
  readonly name: string;
  readonly exportKind: "default" | "exportEquals" | "namespace" | "star" | "type" | "value";
  readonly localName?: string | undefined;
  readonly specifier?: string | undefined;
  readonly declarationKind?: string | undefined;
  readonly reexport?: boolean | undefined;
  readonly targetId?: string | undefined;
  readonly span: SourceSpan;
}

export interface TypeScriptCall {
  readonly id: string;
  readonly file: string;
  readonly ownerId: string;
  readonly expression: string;
  readonly calleeName?: string | undefined;
  readonly receiverName?: string | undefined;
  readonly methodName?: string | undefined;
  readonly arguments: readonly TypeScriptExpression[];
  readonly targetId?: string | undefined;
  readonly span: SourceSpan;
}

export interface TypeScriptTypeReference {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly relationship: Extract<RelationshipType, "RETURNS" | "USES">;
  readonly usage: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
}

export interface TypeScriptHeritage {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly relationship: Extract<RelationshipType, "EXTENDS" | "IMPLEMENTS">;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
}

export interface TypeScriptConstructor {
  readonly id: string;
  readonly classId: string;
  readonly className: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly parameters: readonly TypeScriptConstructorParameter[];
}

export interface TypeScriptConstructorParameter {
  readonly name: string;
  readonly typeName?: string | undefined;
  readonly targetIds: readonly string[];
  readonly decorators: readonly TypeScriptDecorator[];
  readonly span: SourceSpan;
}

export interface TypeScriptCreateExpression {
  readonly id: string;
  readonly ownerId: string;
  readonly targetId: string;
  readonly expression: string;
  readonly file: string;
  readonly span: SourceSpan;
}

export interface TypeScriptThrowExpression {
  readonly id: string;
  readonly ownerId: string;
  readonly exceptionName: string;
  readonly targetId?: string | undefined;
  readonly expression: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly expressionSpan: SourceSpan;
}

export interface TypeScriptEnvironmentAccess {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly access: "read" | "write";
  readonly file: string;
  readonly span: SourceSpan;
}

export interface TypeScriptSemanticModelValidationIssue {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
}

export interface TypeScriptSemanticModelValidationResult {
  readonly ok: boolean;
  readonly issues: readonly TypeScriptSemanticModelValidationIssue[];
}

interface AnalyzerContext {
  readonly root: string;
  readonly absoluteFile: string;
  readonly relativeFile: string;
  readonly sourceFile: ts.SourceFile;
  readonly checker: ts.TypeChecker;
  readonly compilerOptions: ts.CompilerOptions;
  readonly moduleId: string;
  readonly symbols: Map<string, TypeScriptSymbol>;
  readonly classes: TypeScriptClass[];
  readonly interfaces: TypeScriptInterface[];
  readonly functions: TypeScriptFunction[];
  readonly methods: TypeScriptMethod[];
  readonly variables: TypeScriptVariable[];
  readonly enums: TypeScriptEnum[];
  readonly namespaces: TypeScriptNamespace[];
  readonly imports: TypeScriptImport[];
  readonly exports: TypeScriptExport[];
  readonly calls: TypeScriptCall[];
  readonly callSites: Map<ts.CallExpression, CallSite>;
  readonly callableNames: Set<string>;
  readonly manifests: PackageManifests;
  readonly decorators: TypeScriptDecorator[];
  readonly types: TypeScriptTypeReference[];
  readonly heritage: TypeScriptHeritage[];
  readonly constructors: TypeScriptConstructor[];
  readonly creates: TypeScriptCreateExpression[];
  readonly throws: TypeScriptThrowExpression[];
  readonly environmentAccesses: TypeScriptEnvironmentAccess[];
  readonly diagnostics: SoftwareGraphDiagnostic[];
  readonly projectFiles: ReadonlySet<string>;
  readonly declarationIds: Map<ts.Node, string>;
  readonly localSymbols: Map<string, string>;
  readonly importedIdentifiers: Map<string, string>;
  readonly workspacePackages: WorkspacePackages;
  /** Names imported from a package in this repository, with that package's id. */
  readonly workspaceBindings: Map<string, string>;
  readonly variableTypes: Map<string, string>;
  readonly methodsByQualifiedName: Map<string, string>;
  readonly projectMethodsByQualifiedName: Map<string, string>;
  readonly importRecords: ImportRecord[];
  readonly exportRecords: ExportRecord[];
  readonly reexportSources: Map<string, AnalyzerContext>;
  readonly commonJsFunctions: CommonJsFunctionRecord[];
  readonly classExpressions: ClassExpressionRecord[];
}

interface ImportRecord {
  readonly model: TypeScriptImport;
  readonly syntax: "commonjs" | "dynamic" | "esm";
}

interface ExportRecord {
  readonly node: ts.Node;
  readonly model: TypeScriptExport;
}

interface CommonJsFunctionRecord {
  readonly declaration: ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;
  readonly ownerId: string;
}

interface ClassExpressionRecord {
  readonly className: string;
  readonly declaration: ts.ClassExpression;
}

type ImportDetails = Pick<
  TypeScriptImport,
  "defaultBinding" | "importKind" | "namedBindings" | "namespaceBinding" | "sideEffectOnly" | "specifier"
>;

interface CommonJsRequire {
  readonly specifier: string;
  readonly importedName?: string | undefined;
}

interface CommonJsExportTarget {
  readonly name: string;
  readonly exportKind: TypeScriptExport["exportKind"];
}

export const TYPESCRIPT_SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;
export const JAVASCRIPT_SOURCE_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs"] as const;
export const ECMASCRIPT_SOURCE_EXTENSIONS = [
  ...TYPESCRIPT_SOURCE_EXTENSIONS,
  ...JAVASCRIPT_SOURCE_EXTENSIONS,
] as const;
const NON_SOURCE_EXTENSIONS = [".json", ".css", ".scss", ".less", ".svg", ".png", ".jpg", ".wasm"] as const;
export type SourceLanguage = "javascript" | "typescript";
const MAX_INCREMENTAL_PROGRAMS = 1;
const MAX_REEXPORT_HOPS = 8;
const incrementalPrograms = new Map<string, ts.EmitAndSemanticDiagnosticsBuilderProgram>();

export function sourceLanguageForPath(path: string | undefined): SourceLanguage {
  const extension = path ? extname(path).toLowerCase() : "";
  return JAVASCRIPT_SOURCE_EXTENSIONS.includes(extension as (typeof JAVASCRIPT_SOURCE_EXTENSIONS)[number])
    ? "javascript"
    : "typescript";
}

export async function analyze(rootOrInput: string | AnalyzeTypeScriptProjectInput): Promise<TypeScriptProject> {
  const input = typeof rootOrInput === "string" ? { root: rootOrInput } : rootOrInput;
  return analyzeTypeScriptProject(input);
}

/**
 * Read-only, repository-relative source access used to build an in-memory
 * TypeScript compiler host. Structurally compatible with the compiler's
 * `SourceProvider`.
 */
export interface InMemoryHostSources {
  readonly listFiles: () => readonly string[];
  readonly readFile: (relativePath: string) => string | undefined;
  readonly hasFile: (relativePath: string) => boolean;
}

/**
 * Build a {@link ts.CompilerHost} that serves the given repository-relative
 * sources from memory, rooted at `root`. Files known to the provider never
 * touch disk; anything else (notably the TypeScript default library
 * declarations) is delegated to the default filesystem host so type resolution
 * still works.
 */
export function createInMemoryCompilerHost(
  root: string,
  sources: InMemoryHostSources,
  options: ts.CompilerOptions = {},
): ts.CompilerHost {
  const resolvedRoot = resolve(root);
  const base = ts.createCompilerHost(options, true);
  const toRelative = (fileName: string): string => normalizePath(relative(resolvedRoot, resolve(fileName)));
  const fromSources = (fileName: string): string | undefined => {
    const relativePath = toRelative(fileName);
    return sources.hasFile(relativePath) ? sources.readFile(relativePath) : undefined;
  };

  return {
    ...base,
    getCurrentDirectory: () => resolvedRoot,
    getSourceFile: (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
      const contents = fromSources(fileName);

      if (contents !== undefined) {
        return ts.createSourceFile(fileName, contents, languageVersionOrOptions, true);
      }

      return base.getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    },
    readFile: (fileName) => {
      const contents = fromSources(fileName);
      return contents !== undefined ? contents : base.readFile(fileName);
    },
    fileExists: (fileName) => {
      const relativePath = toRelative(fileName);
      return sources.hasFile(relativePath) || base.fileExists(fileName);
    },
    writeFile: () => {
      // Zero-disk: never emit.
    },
  };
}

export function analyzeTypeScriptProject(input: AnalyzeTypeScriptProjectInput): TypeScriptProject {
  // Collected in its own call so that the compiler program, several times the model's size, is free before hashing.
  const project = normalizeTypeScriptProject(collectTypeScriptProject(input));

  return {
    ...project,
    metadata: {
      ...project.metadata,
      deterministicHash: stableHashValue({ ...project, metadata: undefined }),
    },
  };
}

function collectTypeScriptProject(input: AnalyzeTypeScriptProjectInput): TypeScriptProject {
  const root = resolve(input.root);
  const configuredOptions = input.host
    ? (input.compilerOptions ?? {})
    : loadProjectCompilerOptions(root, input.compilerOptions);
  const allowJavaScript = configuredOptions.allowJs !== false;
  const files = (input.files ?? listSourceFiles(root, allowJavaScript))
    .filter((file) => isSupportedSourcePath(file, allowJavaScript))
    .map((file) => resolve(root, file))
    .sort(compareCodeUnits);
  const fileSet = new Set(files.map((file) => normalizePath(resolve(file))));
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    skipLibCheck: true,
    ...configuredOptions,
    allowJs: allowJavaScript,
    checkJs: configuredOptions.checkJs ?? false,
  };
  const fileReader = input.host ?? ts.sys;
  const workspacePackages = new WorkspacePackages(
    files.map((file) => toRelativePath(root, file)),
    (path) => fileReader.readFile(join(root, path)),
  );
  const program = createAnalysisProgram(root, files, compilerOptions, input, workspacePackages);
  const checker = program.getTypeChecker();
  const sourceFiles = program
    .getSourceFiles()
    .filter((sourceFile) => !sourceFile.isDeclarationFile)
    .filter((sourceFile) => fileSet.has(normalizePath(resolve(sourceFile.fileName))))
    .sort((left, right) => compareCodeUnits(toRelativePath(root, left.fileName), toRelativePath(root, right.fileName)));
  const relativeFiles = new Set(sourceFiles.map((sourceFile) => toRelativePath(root, sourceFile.fileName)));
  const symbols = new Map<string, TypeScriptSymbol>();
  const diagnostics: SoftwareGraphDiagnostic[] = [];
  const projectMethodsByQualifiedName = new Map<string, string>();
  const declarationIds = new Map<ts.Node, string>();
  const contexts: AnalyzerContext[] = [];
  const callableNames = new Set<string>();
  const manifests = readPackageManifests(root, relativeFiles, input.host ?? ts.sys);
  const filesModel: TypeScriptSourceFile[] = [];
  const resolveTsConfig = input.host ? undefined : createTsConfigResolver(root, program.getCompilerOptions());

  for (const sourceFile of sourceFiles) {
    const relativeFile = toRelativePath(root, sourceFile.fileName);
    const moduleId = createNodeId({ type: "Module", name: relativeFile });
    const sourceFileModel: TypeScriptSourceFile = {
      id: moduleId,
      file: relativeFile,
      absoluteFile: normalizePath(resolve(sourceFile.fileName)),
      extension: extname(relativeFile),
      span: sourceSpan(sourceFile, sourceFile, relativeFile),
    };
    filesModel.push(sourceFileModel);

    const fileCompilerOptions = resolveTsConfig
      ? resolveTsConfig(dirname(resolve(sourceFile.fileName)))
      : program.getCompilerOptions();

    const context: AnalyzerContext = {
      root,
      absoluteFile: sourceFileModel.absoluteFile,
      relativeFile,
      sourceFile,
      checker,
      compilerOptions: fileCompilerOptions,
      moduleId,
      symbols,
      classes: [],
      interfaces: [],
      functions: [],
      methods: [],
      variables: [],
      enums: [],
      namespaces: [],
      imports: [],
      exports: [],
      calls: [],
      callSites: new Map(),
      callableNames,
      manifests,
      decorators: [],
      types: [],
      heritage: [],
      constructors: [],
      creates: [],
      throws: [],
      environmentAccesses: [],
      diagnostics,
      projectFiles: relativeFiles,
      declarationIds,
      localSymbols: new Map(),
      importedIdentifiers: new Map(),
      workspacePackages,
      workspaceBindings: new Map(),
      variableTypes: new Map(),
      methodsByQualifiedName: new Map(),
      projectMethodsByQualifiedName,
      importRecords: [],
      exportRecords: [],
      reexportSources: new Map(),
      commonJsFunctions: [],
      classExpressions: [],
    };

    addSymbol(context, {
      id: moduleId,
      kind: "Module",
      name: relativeFile,
      file: relativeFile,
      span: sourceFileModel.span,
      metadata: {
        extension: extname(relativeFile),
      },
    });
    collectSyntacticDiagnostics(root, program.getSyntacticDiagnostics(sourceFile), diagnostics);
    contexts.push(context);
  }

  for (const context of contexts) {
    for (const statement of context.sourceFile.statements) {
      collectTopLevelStatement(context, statement, relativeFiles);
    }
    collectRuntimeModuleReferences(context, relativeFiles);
  }

  const contextsByFile = new Map(contexts.map((context) => [context.relativeFile, context] as const));

  for (const context of contexts) {
    resolveReexportSources(context, contextsByFile);
  }

  for (const context of contexts) {
    resolveImportedBindings(context, contextsByFile);
  }

  for (const context of contexts) {
    resolveExports(context);
  }

  // CommonJS facades can re-export another module's callable default. Refresh
  // bindings after export targets are known so downstream require() calls land
  // on the stable declaration rather than stopping at the facade module.
  for (const context of contexts) {
    resolveImportedBindings(context, contextsByFile);
  }

  for (const context of contexts) {
    collectDeclarationSemantics(context);
  }

  for (const symbol of symbols.values()) {
    if (symbol.kind === "Function" || symbol.kind === "Method") {
      callableNames.add(unqualifiedName(symbol.name));
    }
  }

  for (const context of contexts) {
    collectCalls(context);
    collectModuleSemantics(context);
    addCallSiteSummaries(
      context.symbols,
      new Map([[context.relativeFile, context.moduleId]]),
      [...context.callSites.values()],
    );
  }

  return {
    version: TYPESCRIPT_SEMANTIC_MODEL_VERSION,
    root,
    compilerVersion: TYPESCRIPT_ANALYZER_VERSION,
    files: filesModel,
    sourceFiles: filesModel,
    symbols: [...symbols.values()],
    classes: contexts.flatMap((context) => context.classes),
    interfaces: contexts.flatMap((context) => context.interfaces),
    functions: contexts.flatMap((context) => context.functions),
    methods: contexts.flatMap((context) => context.methods),
    variables: contexts.flatMap((context) => context.variables),
    enums: contexts.flatMap((context) => context.enums),
    namespaces: contexts.flatMap((context) => context.namespaces),
    imports: contexts.flatMap((context) => context.imports),
    exports: contexts.flatMap((context) => context.exports),
    calls: contexts.flatMap((context) => context.calls),
    decorators: contexts.flatMap((context) => context.decorators),
    types: contexts.flatMap((context) => context.types),
    heritage: contexts.flatMap((context) => context.heritage),
    constructors: contexts.flatMap((context) => context.constructors),
    creates: contexts.flatMap((context) => context.creates),
    throws: contexts.flatMap((context) => context.throws),
    environmentAccesses: contexts.flatMap((context) => context.environmentAccesses),
    diagnostics: dedupeDiagnostics(diagnostics),
    metadata: {
      generatedAt: "1970-01-01T00:00:00.000Z",
      deterministicHash: "",
      fileCount: filesModel.length,
      symbolCount: symbols.size,
    },
  };
}

interface PackageManifests {
  readonly packageNames: ReadonlySet<string>;
  readonly dependencyNames: ReadonlySet<string>;
}

// Reads the package.json files above the analyzed files.
function readPackageManifests(
  root: string,
  relativeFiles: ReadonlySet<string>,
  host: Pick<ts.CompilerHost, "readFile">,
): PackageManifests {
  const directories = new Set<string>();

  for (const file of relativeFiles) {
    let directory = dirname(file);

    while (!directories.has(directory)) {
      directories.add(directory);
      directory = dirname(directory);
    }
  }

  const manifests = [...directories].map((directory): JsonObject => {
    const manifestPath = join(root, directory, "package.json");
    return ts.readConfigFile(manifestPath, (path) => host.readFile(path)).config ?? {};
  });
  const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  return {
    packageNames: new Set(manifests.map((manifest) => manifest.name).filter((name) => typeof name === "string")),
    dependencyNames: new Set(manifests.flatMap((manifest) =>
      dependencyFields.flatMap((field) => Object.keys(manifest[field] ?? {})))),
  };
}

/** Releases resident TypeScript builders, primarily for tests and constrained runners. */
export function clearTypeScriptProgramCache(): void {
  incrementalPrograms.clear();
}

function createAnalysisProgram(
  root: string,
  files: readonly string[],
  compilerOptions: ts.CompilerOptions,
  input: AnalyzeTypeScriptProjectInput,
  workspacePackages: WorkspacePackages,
): ts.Program {
  if (input.host || input.incremental === false) {
    const host = input.host ?? rootHostAt(root, ts.createCompilerHost(compilerOptions));
    return ts.createProgram(files, compilerOptions, resolveWorkspaceImports(root, host, compilerOptions, workspacePackages));
  }

  const key = stableHash(stableStringify({ root, files, compilerOptions, manifests: workspacePackages.manifests }));
  const oldProgram = incrementalPrograms.get(key);
  const host = resolveWorkspaceImports(
    root,
    rootHostAt(root, ts.createIncrementalCompilerHost(compilerOptions)),
    compilerOptions,
    workspacePackages,
  );
  const builder = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
    files,
    compilerOptions,
    host,
    oldProgram,
  );
  rememberIncrementalProgram(key, builder);
  return builder.getProgram();
}

/** TypeScript looks for `@types` from the host's current directory, which is the folder Ontoly was started in. */
function rootHostAt(root: string, host: ts.CompilerHost): ts.CompilerHost {
  return { ...host, getCurrentDirectory: () => root };
}

/** Lets the checker follow imports of workspace packages to their source, which TypeScript only does once they are built. */
function resolveWorkspaceImports(
  root: string,
  host: ts.CompilerHost,
  compilerOptions: ts.CompilerOptions,
  workspacePackages: WorkspacePackages,
): ts.CompilerHost {
  const resolveLiterals = createModuleResolver(host, compilerOptions);
  const resolveModuleNameLiterals: ModuleResolver = (literals, containingFile, ...context) =>
    resolveLiterals(literals, containingFile, ...context).map((resolution, index) => {
      const { resolvedModule } = resolution;
      const specifier = literals[index]?.text;

      if (specifier === undefined || (resolvedModule && !resolvedModule.isExternalLibraryImport)) {
        return resolution;
      }

      const importer = toRelativePath(root, containingFile);
      const entry = workspacePackages.findEntry(specifier, importer, resolvedModule?.resolvedFileName);
      return entry === undefined
        ? resolution
        : { resolvedModule: { resolvedFileName: join(root, entry), extension: extname(entry) } };
    });

  // A host can be a class, so its methods stay bound to it. It can be frozen, so it is not the proxy's own target.
  return new Proxy<ts.CompilerHost>(Object.create(host), {
    get: (_target, property) => {
      if (property === "resolveModuleNameLiterals") {
        return resolveModuleNameLiterals;
      }

      const member: unknown = Reflect.get(host, property, host);
      return typeof member === "function" ? member.bind(host) : member;
    },
  });
}

type ModuleResolver = NonNullable<ts.CompilerHost["resolveModuleNameLiterals"]>;

function findExtension(file: string): string {
  return /\.d\.[cm]?ts$/.exec(file)?.[0] ?? extname(file);
}

/** Resolves modules as `ts.createProgram` does for `host`: the host's own resolver comes first. */
function createModuleResolver(host: ts.CompilerHost, compilerOptions: ts.CompilerOptions): ModuleResolver {
  if (host.resolveModuleNameLiterals) {
    return host.resolveModuleNameLiterals.bind(host);
  }

  if (host.resolveModuleNames) {
    return (literals, containingFile, redirectedReference, options, containingSourceFile, reusedNames) => {
      const names = literals.map((literal) => literal.text);
      const reused = reusedNames?.map((literal) => literal.text);
      const resolvedModules = host.resolveModuleNames?.(
        names, containingFile, reused, redirectedReference, options, containingSourceFile,
      ) ?? [];
      return resolvedModules.map((resolvedModule) => ({
        resolvedModule: resolvedModule && { extension: findExtension(resolvedModule.resolvedFileName), ...resolvedModule },
      }));
    };
  }

  const cache = host.getModuleResolutionCache?.() ?? ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    (fileName) => host.getCanonicalFileName(fileName),
    compilerOptions,
  );
  return (literals, containingFile, redirectedReference, options, containingSourceFile) =>
    literals.map((literal) => ts.resolveModuleName(
      literal.text,
      containingFile,
      options,
      host,
      cache,
      redirectedReference,
      ts.getModeForUsageLocation(containingSourceFile, literal, options),
    ));
}

function rememberIncrementalProgram(
  key: string,
  program: ts.EmitAndSemanticDiagnosticsBuilderProgram,
): void {
  incrementalPrograms.delete(key);
  incrementalPrograms.set(key, program);

  while (incrementalPrograms.size > MAX_INCREMENTAL_PROGRAMS) {
    const oldest = incrementalPrograms.keys().next().value as string | undefined;
    if (oldest === undefined) {
      break;
    }
    incrementalPrograms.delete(oldest);
  }
}

export function serializeTypeScriptProject(project: TypeScriptProject): string {
  return `${JSON.stringify(normalizeTypeScriptProject(project), null, 2)}\n`;
}

export function deserializeTypeScriptProject(contents: string): TypeScriptProject {
  return normalizeTypeScriptProject(JSON.parse(contents) as TypeScriptProject);
}

export function writeTypeScriptSemanticModel(project: TypeScriptProject, path: string): void {
  writeFileSync(path, serializeTypeScriptProject(project), "utf8");
}

export function validateTypeScriptSemanticModel(project: TypeScriptProject): TypeScriptSemanticModelValidationResult {
  const issues: TypeScriptSemanticModelValidationIssue[] = [];
  const symbolIds = new Set<string>();

  if (project.version !== TYPESCRIPT_SEMANTIC_MODEL_VERSION) {
    issues.push({
      code: "UNSUPPORTED_TYPESCRIPT_SEMANTIC_MODEL_VERSION",
      severity: "error",
      message: `Unsupported TypeScript semantic model version ${project.version}.`,
    });
  }

  for (const symbol of project.symbols) {
    if (symbolIds.has(symbol.id)) {
      issues.push({
        code: "DUPLICATE_TYPESCRIPT_SYMBOL",
        severity: "error",
        message: `Duplicate TypeScript symbol id ${symbol.id}.`,
      });
    }

    symbolIds.add(symbol.id);
  }

  for (const call of project.calls) {
    if (!symbolIds.has(call.ownerId)) {
      issues.push({
        code: "MISSING_CALL_OWNER",
        severity: "error",
        message: `Call ${call.id} references missing owner ${call.ownerId}.`,
      });
    }
  }

  for (const decorator of project.decorators) {
    if (decorator.targetKind !== "Parameter" && !symbolIds.has(decorator.targetId)) {
      issues.push({
        code: "MISSING_DECORATOR_TARGET",
        severity: "error",
        message: `Decorator ${decorator.id} references missing target ${decorator.targetId}.`,
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== "error"),
    issues: issues.sort((left, right) => compareCodeUnits(left.code, right.code) || compareCodeUnits(left.message, right.message)),
  };
}

function collectTopLevelStatement(
  context: AnalyzerContext,
  statement: ts.Statement,
  relativeFiles: ReadonlySet<string>,
): void {
  if (ts.isImportDeclaration(statement)) {
    addImport(context, statement, relativeFiles);
    return;
  }

  if (ts.isExportDeclaration(statement)) {
    addExportDeclaration(context, statement);
    return;
  }

  if (ts.isExportAssignment(statement)) {
    addExportAssignment(context, statement);
    return;
  }

  if (ts.isFunctionDeclaration(statement)) {
    const name = declarationName(statement.name, statement);

    if (name) {
      const id = addDeclarationSymbol(context, "Function", name, statement, functionMetadata(statement));
      context.functions.push({
        id,
        name,
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, statement, context.relativeFile),
        async: hasModifier(statement, ts.SyntaxKind.AsyncKeyword),
        generator: Boolean(statement.asteriskToken),
        parameters: statement.parameters.length,
        typeParameters: statement.typeParameters?.length ?? 0,
        exported: isExported(statement),
        default: isDefaultExport(statement),
        declarationKind: "function",
      });
      addExportForDeclaration(context, statement, name, "function", id, symbolExportKind(statement, "value"));
    }

    return;
  }

  if (ts.isClassDeclaration(statement)) {
    const name = declarationName(statement.name, statement);

    if (name) {
      const id = addDeclarationSymbol(context, "Class", name, statement, classMetadata(statement));
      const decorators = addDecorators(context, statement, id, "Class");
      context.classes.push({
        id,
        name,
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, statement, context.relativeFile),
        decorators,
        typeParameters: statement.typeParameters?.length ?? 0,
        abstract: hasModifier(statement, ts.SyntaxKind.AbstractKeyword),
        exported: isExported(statement),
        default: isDefaultExport(statement),
      });
      addExportForDeclaration(context, statement, name, "class", id, symbolExportKind(statement, "value"));
      addClassMethodSymbols(context, statement, name, id);
    }

    return;
  }

  if (ts.isInterfaceDeclaration(statement)) {
    const id = addDeclarationSymbol(context, "Interface", statement.name.text, statement, interfaceMetadata(statement));
    context.interfaces.push({
      id,
      name: statement.name.text,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, statement, context.relativeFile),
      typeParameters: statement.typeParameters?.length ?? 0,
      exported: isExported(statement),
    });
    addExportForDeclaration(context, statement, statement.name.text, "interface", id, symbolExportKind(statement, "type"));
    return;
  }

  if (ts.isTypeAliasDeclaration(statement)) {
    const id = addDeclarationSymbol(context, "TypeAlias", statement.name.text, statement, typeAliasMetadata(statement));
    addExportForDeclaration(context, statement, statement.name.text, "type-alias", id, symbolExportKind(statement, "type"));
    return;
  }

  if (ts.isEnumDeclaration(statement)) {
    const id = addDeclarationSymbol(context, "Enum", statement.name.text, statement, enumMetadata(statement));
    context.enums.push({
      id,
      name: statement.name.text,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, statement, context.relativeFile),
      exported: isExported(statement),
      const: hasModifier(statement, ts.SyntaxKind.ConstKeyword),
      members: statement.members.length,
    });
    addExportForDeclaration(context, statement, statement.name.text, "enum", id, symbolExportKind(statement, "value"));
    return;
  }

  if (ts.isModuleDeclaration(statement)) {
    const name = statement.name.getText(context.sourceFile).replace(/^["']|["']$/g, "");
    const id = addDeclarationSymbol(context, "Namespace", name, statement, {
      exported: isExported(statement),
      default: false,
      declarationKind: ts.isStringLiteral(statement.name) ? "external-module" : "namespace",
    });
    context.namespaces.push({
      id,
      name,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, statement, context.relativeFile),
      exported: isExported(statement),
      declarationKind: ts.isStringLiteral(statement.name) ? "external-module" : "namespace",
    });
    addExportForDeclaration(context, statement, statement.name.getText(context.sourceFile), "namespace", id, symbolExportKind(statement, "value"));
    return;
  }

  if (ts.isVariableStatement(statement)) {
    addCommonJsVariableImports(context, statement, relativeFiles);
    addFunctionVariableSymbols(context, statement);
    addClassVariableSymbols(context, statement);
    collectVariables(context, statement, context.moduleId);
    return;
  }

  if (ts.isExpressionStatement(statement)) {
    addCommonJsExpression(context, statement, relativeFiles);
  }
}

function addDeclarationSymbol(
  context: AnalyzerContext,
  kind: NodeType,
  name: string,
  node: ts.Node,
  metadata: JsonObject,
): string {
  const id = createNodeId({ type: kind, file: context.relativeFile, name });

  addSymbol(context, {
    id,
    kind,
    name,
    file: context.relativeFile,
    span: sourceSpan(context.sourceFile, node, context.relativeFile),
    metadata,
  });

  if (kind === "Method") {
    context.methodsByQualifiedName.set(name, id);
    context.projectMethodsByQualifiedName.set(name, id);
  } else {
    context.localSymbols.set(name, id);
  }

  context.declarationIds.set(node, id);

  return id;
}

function addClassMethodSymbols(
  context: AnalyzerContext,
  declaration: ts.ClassLikeDeclaration,
  className: string,
  classId: string,
): void {
  for (const member of declaration.members) {
    if (!ts.isMethodDeclaration(member) || !member.name) {
      continue;
    }

    const methodName = propertyNameToString(member.name);

    if (!methodName) {
      continue;
    }

    const qualifiedName = `${className}.${methodName}`;
    const id = addDeclarationSymbol(context, "Method", qualifiedName, member, methodMetadata(member));
    const decorators = addDecorators(context, member, id, "Method");

    context.methods.push({
      id,
      name: qualifiedName,
      classId,
      className,
      methodName,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, member, context.relativeFile),
      decorators,
      async: hasModifier(member, ts.SyntaxKind.AsyncKeyword),
      static: hasModifier(member, ts.SyntaxKind.StaticKeyword),
      abstract: hasModifier(member, ts.SyntaxKind.AbstractKeyword),
      parameters: member.parameters.length,
      typeParameters: member.typeParameters?.length ?? 0,
    });
  }
}

function addDecorators(
  context: AnalyzerContext,
  node: ts.Node,
  targetId: string,
  targetKind: NodeType | "Parameter",
): readonly TypeScriptDecorator[] {
  const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
  const models: TypeScriptDecorator[] = [];

  for (const decorator of decorators) {
    const name = expressionDisplayName(context.sourceFile, decorator.expression);

    if (!name) {
      continue;
    }

    const span = sourceSpan(context.sourceFile, decorator, context.relativeFile);
    const model: TypeScriptDecorator = {
      id: `tsdecorator:${stableHash(`${context.relativeFile}|${targetId}|${decorator.getStart(context.sourceFile)}|${decorator.getText(context.sourceFile)}`)}`,
      name: unqualifiedName(name),
      expression: decorator.expression.getText(context.sourceFile),
      arguments: decoratorArguments(decorator, context.sourceFile),
      targetId,
      targetKind,
      file: context.relativeFile,
      span,
    };
    context.decorators.push(model);
    models.push(model);
  }

  return models;
}

function addImport(
  context: AnalyzerContext,
  declaration: ts.ImportDeclaration,
  relativeFiles: ReadonlySet<string>,
): void {
  addImportModel(context, declaration, importDetails(declaration), relativeFiles, "esm");
}

function addImportModel(
  context: AnalyzerContext,
  node: ts.Node,
  details: ImportDetails,
  relativeFiles: ReadonlySet<string>,
  syntax: ImportRecord["syntax"],
): TypeScriptImport {
  const resolved = resolveImport(context, relativeFiles, details.specifier);
  const id = createNodeId({
    type: "Import",
    file: context.relativeFile,
    name: `${details.specifier}:${stableHash(importKey(details))}`,
  });
  const span = sourceSpan(context.sourceFile, node, context.relativeFile);
  const model: TypeScriptImport = withOptionalProperties({
    id,
    file: context.relativeFile,
    moduleId: context.moduleId,
    specifier: details.specifier,
    importKind: details.importKind,
    namedBindings: details.namedBindings,
    sideEffectOnly: details.sideEffectOnly,
    targetId: resolved.targetId,
    targetKind: resolved.targetKind,
    targetName: resolved.targetName,
    span,
  }, {
    defaultBinding: details.defaultBinding,
    namespaceBinding: details.namespaceBinding,
    targetFile: resolved.targetFile,
    unresolved: resolved.unresolved,
  });

  const existing = context.imports.find((item) => item.id === id);

  if (existing) {
    return existing;
  }

  context.imports.push(model);
  context.importRecords.push({ model, syntax });
  addSymbol(context, {
    id,
    kind: "Import",
    name: details.specifier,
    file: context.relativeFile,
    span,
    metadata: withOptionalProperties<JsonObject, JsonObject>({
      specifier: details.specifier,
      importKind: details.importKind,
      namedBindings: details.namedBindings.map(importBindingText).sort(),
      sideEffectOnly: details.sideEffectOnly,
    }, {
      defaultBinding: details.defaultBinding,
      namespaceBinding: details.namespaceBinding,
      syntax: syntax === "esm" ? undefined : syntax,
      targetFile: resolved.targetFile,
      unresolved: resolved.unresolved,
    }),
  });

  if (resolved.unresolved) {
    context.diagnostics.push(diagnostic({
      code: "TYPESCRIPT_BROKEN_IMPORT",
      severity: "warning",
      message: `Could not resolve import "${details.specifier}" from ${context.relativeFile}.`,
      span,
      metadata: {
        file: context.relativeFile,
        specifier: details.specifier,
        analyzer: TYPESCRIPT_ANALYZER_NAME,
      },
    }));
  }

  return model;
}

function collectRuntimeModuleReferences(
  context: AnalyzerContext,
  relativeFiles: ReadonlySet<string>,
): void {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const dynamicSpecifier = dynamicImportSpecifier(node);

      if (dynamicSpecifier && !context.imports.some((item) => item.specifier === dynamicSpecifier)) {
        addImportModel(context, node, {
          specifier: dynamicSpecifier,
          importKind: "value",
          namedBindings: [],
          sideEffectOnly: true,
        }, relativeFiles, "dynamic");
      }

      const required = commonJsRequire(node);

      if (required && !context.imports.some((item) => item.specifier === required.specifier)) {
        addImportModel(context, node, {
          specifier: required.specifier,
          importKind: "value",
          namedBindings: [],
          sideEffectOnly: true,
        }, relativeFiles, "commonjs");
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(context.sourceFile);
}

function addCommonJsVariableImports(
  context: AnalyzerContext,
  statement: ts.VariableStatement,
  relativeFiles: ReadonlySet<string>,
): void {
  for (const declaration of statement.declarationList.declarations) {
    const required = declaration.initializer ? commonJsRequire(declaration.initializer) : undefined;

    if (!required) {
      continue;
    }

    const details = commonJsImportDetails(declaration.name, required);
    addImportModel(context, declaration, details, relativeFiles, "commonjs");
  }
}

function addCommonJsExpression(
  context: AnalyzerContext,
  statement: ts.ExpressionStatement,
  relativeFiles: ReadonlySet<string>,
): void {
  const required = commonJsRequire(statement.expression)
    ?? (ts.isBinaryExpression(statement.expression) ? commonJsRequire(statement.expression.right) : undefined);

  if (required) {
    addImportModel(context, statement, {
      specifier: required.specifier,
      importKind: "value",
      namedBindings: [],
      sideEffectOnly: true,
    }, relativeFiles, "commonjs");
  }

  addCommonJsExports(context, statement.expression);
}

function commonJsImportDetails(
  binding: ts.BindingName,
  required: CommonJsRequire,
): ImportDetails {
  if (ts.isObjectBindingPattern(binding)) {
    const namedBindings = binding.elements.flatMap((element): TypeScriptImportBinding[] => {
      if (!ts.isIdentifier(element.name)) {
        return [];
      }

      const importedName = element.propertyName
        ? propertyNameToString(element.propertyName)
        : element.name.text;
      return importedName
        ? [{ localName: element.name.text, importedName, typeOnly: false }]
        : [];
    }).sort(compareImportBindings);

    return {
      specifier: required.specifier,
      importKind: "value",
      namedBindings,
      sideEffectOnly: false,
    };
  }

  if (!ts.isIdentifier(binding)) {
    return {
      specifier: required.specifier,
      importKind: "value",
      namedBindings: [],
      sideEffectOnly: false,
    };
  }

  if (required.importedName) {
    return {
      specifier: required.specifier,
      importKind: "value",
      namedBindings: [{ localName: binding.text, importedName: required.importedName, typeOnly: false }],
      sideEffectOnly: false,
    };
  }

  return {
    specifier: required.specifier,
    importKind: "value",
    namespaceBinding: binding.text,
    namedBindings: [],
    sideEffectOnly: false,
  };
}

function addExportDeclaration(context: AnalyzerContext, declaration: ts.ExportDeclaration): void {
  const specifier = moduleSpecifierText(declaration.moduleSpecifier);
  const exportClause = declaration.exportClause;

  if (!exportClause) {
    addExport(context, declaration, {
      name: "*",
      exportKind: "star",
      specifier,
      reexport: Boolean(specifier),
    });
    return;
  }

  if (ts.isNamespaceExport(exportClause)) {
    addExport(context, declaration, {
      name: exportClause.name.text,
      exportKind: "namespace",
      specifier,
      reexport: Boolean(specifier),
    });
    return;
  }

  for (const element of exportClause.elements) {
    const localName = element.propertyName?.text ?? element.name.text;
    const typeOnly = declaration.isTypeOnly || element.isTypeOnly;
    addExport(context, element, {
      name: element.name.text,
      exportKind: typeOnly ? "type" : "value",
      localName,
      specifier,
      reexport: Boolean(specifier),
    });
  }
}

function addExportAssignment(context: AnalyzerContext, declaration: ts.ExportAssignment): void {
  addExport(context, declaration, {
    name: declaration.isExportEquals ? "export=" : "default",
    exportKind: declaration.isExportEquals ? "exportEquals" : "default",
    localName: declaration.expression.getText(context.sourceFile),
  });
}

function addExport(
  context: AnalyzerContext,
  node: ts.Node,
  details: Omit<TypeScriptExport, "id" | "file" | "moduleId" | "span">,
): TypeScriptExport {
  const idName = details.name === "*" ? `*:${stableHash(details.specifier ?? "local")}` : details.name;
  const id = createNodeId({ type: "Export", file: context.relativeFile, name: idName });
  const span = sourceSpan(context.sourceFile, node, context.relativeFile);
  const model = withOptionalProperties<TypeScriptExport, Partial<TypeScriptExport>>({
    id,
    file: context.relativeFile,
    moduleId: context.moduleId,
    name: details.name,
    exportKind: details.exportKind,
    span,
  }, {
    localName: details.localName,
    specifier: details.specifier,
    declarationKind: details.declarationKind,
    reexport: details.reexport,
    targetId: details.targetId,
  });

  context.exports.push(model);
  context.exportRecords.push({ node, model });
  addSymbol(context, {
    id,
    kind: "Export",
    name: details.name,
    file: context.relativeFile,
    span,
    metadata: withOptionalProperties<JsonObject, JsonObject>({
      exportKind: details.exportKind,
    }, {
      localName: details.localName,
      specifier: details.specifier,
      declarationKind: details.declarationKind,
      reexport: details.reexport,
    }),
  });

  return model;
}

function addExportForDeclaration(
  context: AnalyzerContext,
  node: ts.Node,
  localName: string,
  declarationKind: string,
  targetId: string,
  exportKind: TypeScriptExport["exportKind"] | undefined,
): void {
  if (!exportKind) {
    return;
  }

  addExport(context, node, {
    name: exportKind === "default" ? "default" : localName,
    exportKind,
    localName,
    declarationKind,
    targetId,
  });
}

function addCommonJsExports(context: AnalyzerContext, expression: ts.Expression): void {
  if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
    return;
  }

  if (ts.isBinaryExpression(expression.right)) {
    addCommonJsExports(context, expression.right);
  }

  const target = commonJsExportTarget(expression.left);

  if (!target) {
    return;
  }

  const required = commonJsRequire(expression.right);
  const requiredImport = required
    ? context.imports.find((item) => item.specifier === required.specifier)
    : undefined;
  const targetId = commonJsExportValueTarget(context, target, expression.right, requiredImport);
  const localName = targetId
    ? context.symbols.get(targetId)?.name
    : required?.importedName ?? (required ? "default" : expressionDisplayName(context.sourceFile, expression.right));

  addExport(context, expression, withOptionalProperties({
    name: target.name,
    exportKind: target.exportKind,
    declarationKind: "commonjs",
  }, {
    localName,
    specifier: required?.specifier,
    reexport: required ? true : undefined,
    targetId,
  }));

  if (target.name === "default" && targetId) {
    context.localSymbols.set("default", targetId);
  }

  if (target.name === "default" && ts.isObjectLiteralExpression(expression.right)) {
    addCommonJsObjectExports(context, expression.right);
  }
}

function commonJsExportValueTarget(
  context: AnalyzerContext,
  target: CommonJsExportTarget,
  expression: ts.Expression,
  requiredImport: TypeScriptImport | undefined,
): string | undefined {
  if (isCommonJsFunction(expression)) {
    return addCommonJsFunctionSymbol(
      context,
      expression,
      commonJsFunctionName(target.name, expression),
      target.name === "default",
    );
  }

  if (ts.isClassExpression(expression)) {
    return addClassExpressionSymbol(
      context,
      expression,
      expression.name?.text ?? target.name,
      true,
      target.name === "default",
    );
  }

  return requiredImport?.targetKind === "Package"
    ? requiredImport.targetId
    : resolveExpressionTarget(context, expression);
}

function addCommonJsObjectExports(context: AnalyzerContext, object: ts.ObjectLiteralExpression): void {
  for (const property of object.properties) {
    if (ts.isShorthandPropertyAssignment(property)) {
      const targetId = context.localSymbols.get(property.name.text);
      addExport(context, property, withOptionalProperties({
        name: property.name.text,
        exportKind: "value" as const,
        localName: property.name.text,
        declarationKind: "commonjs-object",
      }, { targetId }));
      continue;
    }

    if (ts.isPropertyAssignment(property)) {
      const name = propertyNameToString(property.name);

      if (!name) {
        continue;
      }

      const targetId = isCommonJsFunction(property.initializer)
        ? addCommonJsFunctionSymbol(context, property.initializer, name, false)
        : resolveExpressionTarget(context, property.initializer);
      addExport(context, property, withOptionalProperties({
        name,
        exportKind: "value" as const,
        declarationKind: "commonjs-object",
      }, {
        localName: targetId ? context.symbols.get(targetId)?.name : expressionDisplayName(context.sourceFile, property.initializer),
        targetId,
      }));
      continue;
    }

    if (ts.isMethodDeclaration(property) && property.body) {
      const name = propertyNameToString(property.name);

      if (!name) {
        continue;
      }

      const targetId = addCommonJsFunctionSymbol(context, property, name, false);
      addExport(context, property, {
        name,
        exportKind: "value",
        localName: name,
        declarationKind: "commonjs-object-method",
        targetId,
      });
    }
  }
}

function addCommonJsFunctionSymbol(
  context: AnalyzerContext,
  declaration: CommonJsFunctionRecord["declaration"],
  name: string,
  defaultExport: boolean,
): string {
  const existing = context.localSymbols.get(name);

  if (existing) {
    return existing;
  }

  const id = addDeclarationSymbol(context, "Function", name, declaration, {
    async: hasModifier(declaration, ts.SyntaxKind.AsyncKeyword),
    generator: "asteriskToken" in declaration ? Boolean(declaration.asteriskToken) : false,
    exported: true,
    default: defaultExport,
    parameters: declaration.parameters.length,
    typeParameters: declaration.typeParameters?.length ?? 0,
    declarationKind: "assignment",
  });
  context.functions.push({
    id,
    name,
    file: context.relativeFile,
    span: sourceSpan(context.sourceFile, declaration, context.relativeFile),
    async: hasModifier(declaration, ts.SyntaxKind.AsyncKeyword),
    generator: "asteriskToken" in declaration ? Boolean(declaration.asteriskToken) : false,
    parameters: declaration.parameters.length,
    typeParameters: declaration.typeParameters?.length ?? 0,
    exported: true,
    default: defaultExport,
    declarationKind: "assignment",
  });
  context.commonJsFunctions.push({ declaration, ownerId: id });
  return id;
}

function commonJsFunctionName(
  exportName: string,
  declaration: CommonJsFunctionRecord["declaration"],
): string {
  if (ts.isFunctionExpression(declaration) && declaration.name) {
    return declaration.name.text;
  }

  return exportName;
}

function isCommonJsFunction(expression: ts.Expression): expression is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression);
}

function addFunctionVariableSymbols(context: AnalyzerContext, statement: ts.VariableStatement): void {
  for (const declaration of statement.declarationList.declarations) {
    if (!ts.isIdentifier(declaration.name) || !declaration.initializer || !isFunctionLikeInitializer(declaration.initializer)) {
      continue;
    }

    const name = declaration.name.text;
    const id = addDeclarationSymbol(context, "Function", name, declaration, {
      ...functionMetadata(declaration.initializer),
      declarationKind: "variable",
      exported: isExported(statement),
      default: false,
    });

    context.functions.push({
      id,
      name,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, declaration, context.relativeFile),
      async: hasModifier(declaration.initializer, ts.SyntaxKind.AsyncKeyword),
      generator: false,
      parameters: declaration.initializer.parameters.length,
      typeParameters: declaration.initializer.typeParameters?.length ?? 0,
      exported: isExported(statement),
      default: false,
      declarationKind: "variable",
    });
    addExportForDeclaration(context, statement, name, "variable", id, symbolExportKind(statement, "value"));
  }
}

function addClassVariableSymbols(context: AnalyzerContext, statement: ts.VariableStatement): void {
  for (const declaration of statement.declarationList.declarations) {
    if (!ts.isIdentifier(declaration.name) || !declaration.initializer || !ts.isClassExpression(declaration.initializer)) {
      continue;
    }

    const targetId = addClassExpressionSymbol(
      context,
      declaration.initializer,
      declaration.name.text,
      isExported(statement),
      false,
    );
    addExportForDeclaration(
      context,
      statement,
      declaration.name.text,
      "class-variable",
      targetId,
      symbolExportKind(statement, "value"),
    );
  }
}

function addClassExpressionSymbol(
  context: AnalyzerContext,
  declaration: ts.ClassExpression,
  name: string,
  exported: boolean,
  defaultExport: boolean,
): string {
  const existing = context.localSymbols.get(name);

  if (existing) {
    return existing;
  }

  const id = addDeclarationSymbol(context, "Class", name, declaration, {
    ...classMetadata(declaration),
    exported,
    default: defaultExport,
    declarationKind: "class-expression",
  });
  const decorators = addDecorators(context, declaration, id, "Class");
  context.classes.push({
    id,
    name,
    file: context.relativeFile,
    span: sourceSpan(context.sourceFile, declaration, context.relativeFile),
    decorators,
    typeParameters: declaration.typeParameters?.length ?? 0,
    abstract: hasModifier(declaration, ts.SyntaxKind.AbstractKeyword),
    exported,
    default: defaultExport,
  });
  addClassMethodSymbols(context, declaration, name, id);
  context.classExpressions.push({ className: name, declaration });
  return id;
}

function collectVariables(context: AnalyzerContext, node: ts.Node, ownerId: string): void {
  const visit = (child: ts.Node): void => {
    if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name)) {
      const initializer = child.initializer;
      const model: TypeScriptVariable = withOptionalProperties({
        id: `tsvar:${stableHash(`${context.relativeFile}|${child.name.text}|${child.getStart(context.sourceFile)}`)}`,
        name: child.name.text,
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, child, context.relativeFile),
        ownerId,
      }, {
        typeName: child.type?.getText(context.sourceFile),
        initializerText: initializer?.getText(context.sourceFile),
        initializerCalleeName: initializer && (ts.isCallExpression(initializer) || ts.isNewExpression(initializer))
          ? expressionDisplayName(context.sourceFile, initializer.expression)
          : undefined,
        initializerKind: initializer ? ts.SyntaxKind[initializer.kind] : undefined,
      });

      context.variables.push(model);

      if (initializer && ts.isNewExpression(initializer)) {
        const className = unqualifiedName(expressionDisplayName(context.sourceFile, initializer.expression) ?? "");

        if (className) {
          context.variableTypes.set(child.name.text, className);
        }
      }
    }

    ts.forEachChild(child, visit);
  };

  visit(node);
}

function resolveImportedBindings(
  context: AnalyzerContext,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
): void {
  for (const record of context.importRecords) {
    const targetContext = record.model.targetFile ? contextsByFile.get(record.model.targetFile) : undefined;

    if (targetContext && record.model.targetKind === "Package") {
      rememberWorkspaceBindings(context, record.model);
    }

    if (record.model.defaultBinding) {
      context.importedIdentifiers.set(
        record.model.defaultBinding,
        targetContext?.localSymbols.get("default") ?? record.model.targetId,
      );
    }

    if (record.model.namespaceBinding) {
      const targetId = record.syntax === "commonjs"
        ? commonJsDefaultTarget(targetContext) ?? record.model.targetId
        : record.model.targetId;
      context.importedIdentifiers.set(record.model.namespaceBinding, targetId);
    }

    const bindings = record.model.namedBindings.map((binding): TypeScriptImportBinding => {
      const targetId = (targetContext && resolveModuleMember(targetContext, binding.importedName, contextsByFile))
        ?? record.model.targetId;
      context.importedIdentifiers.set(binding.localName, targetId);
      return { ...binding, targetId };
    });
    replaceImport(context, record.model.id, { ...record.model, namedBindings: bindings });
  }
}

function rememberWorkspaceBindings(context: AnalyzerContext, model: TypeScriptImport): void {
  const names = [model.defaultBinding, model.namespaceBinding, ...model.namedBindings.map((binding) => binding.localName)];

  for (const name of names) {
    if (name !== undefined) {
      context.workspaceBindings.set(name, model.targetId);
    }
  }
}

function resolveReexportSources(
  context: AnalyzerContext,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
): void {
  for (const item of context.exports) {
    const source = item.specifier ? resolveExportTargetContext(context, contextsByFile, item.specifier) : undefined;

    if (source) {
      context.reexportSources.set(item.id, source);
    }
  }
}

// undefined: the module does not export the name; null: ambiguous, outside the analyzed files or too deep.
function resolveModuleMember(
  context: AnalyzerContext,
  name: string,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  hopsLeft = MAX_REEXPORT_HOPS,
): string | null | undefined {
  return resolveExportedSymbol(context, name, contextsByFile, hopsLeft) ?? context.localSymbols.get(name);
}

function resolveExportedSymbol(
  context: AnalyzerContext,
  name: string,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  hopsLeft: number,
): string | null | undefined {
  if (hopsLeft === 0) {
    return null;
  }

  const namedExport = context.exports.find((item) => item.name === name && item.exportKind !== "star");

  if (namedExport) {
    return resolveNamedExport(context, namedExport, contextsByFile, hopsLeft);
  }

  return name === "default" ? undefined : resolveStarExports(context, name, contextsByFile, hopsLeft);
}

function resolveNamedExport(
  context: AnalyzerContext,
  namedExport: TypeScriptExport,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  hopsLeft: number,
): string | null {
  const localName = namedExport.localName ?? namedExport.name;

  if (!namedExport.specifier) {
    return context.localSymbols.get(localName) ?? resolveImportedName(context, localName, contextsByFile, hopsLeft - 1) ?? null;
  }

  const source = context.reexportSources.get(namedExport.id);

  if (!source || namedExport.exportKind === "namespace") {
    return null;
  }

  return resolveExportedSymbol(source, localName, contextsByFile, hopsLeft - 1) ?? null;
}

function resolveImportedName(
  context: AnalyzerContext,
  localName: string,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  hopsLeft: number,
): string | null | undefined {
  for (const record of context.importRecords) {
    const binding = record.model.namedBindings.find((candidate) => candidate.localName === localName);

    if (!binding) {
      continue;
    }

    const source = record.model.targetFile ? contextsByFile.get(record.model.targetFile) : undefined;
    return source ? resolveModuleMember(source, binding.importedName, contextsByFile, hopsLeft) : null;
  }

  return null;
}

function resolveStarExports(
  context: AnalyzerContext,
  name: string,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  hopsLeft: number,
): string | null | undefined {
  const declarationIds = context.exports
    .filter((item) => item.exportKind === "star")
    .map((item) => {
      const source = context.reexportSources.get(item.id);
      return source ? resolveExportedSymbol(source, name, contextsByFile, hopsLeft - 1) : null;
    });

  if (declarationIds.includes(null)) {
    return null;
  }

  const distinctIds = new Set(declarationIds.filter((id) => id !== undefined));
  return distinctIds.size > 1 ? null : distinctIds.values().next().value;
}

function resolveExports(context: AnalyzerContext): void {
  for (const record of context.exportRecords) {
    const targetContext = record.model.specifier ? context.reexportSources.get(record.model.id) : context;
    const targetId = record.model.targetId ?? resolveExportTarget(record.model, targetContext) ?? record.model.id;
    replaceExport(context, record.model.id, { ...record.model, targetId });
  }
}

function resolveExportTargetContext(
  context: AnalyzerContext,
  contextsByFile: ReadonlyMap<string, AnalyzerContext>,
  specifier: string,
): AnalyzerContext | undefined {
  const resolved = resolveImport(context, context.projectFiles, specifier);
  return resolved.targetFile ? contextsByFile.get(resolved.targetFile) : undefined;
}

function resolveExportTarget(
  model: TypeScriptExport,
  targetContext: AnalyzerContext | undefined,
): string | undefined {
  if (!targetContext) {
    return undefined;
  }

  if (model.exportKind === "star" || model.exportKind === "namespace") {
    return targetContext.moduleId;
  }

  const name = model.localName ?? model.name;
  return targetContext.localSymbols.get(name)
    ?? targetContext.importedIdentifiers.get(name)
    ?? (model.exportKind === "exportEquals" && model.specifier ? targetContext.moduleId : undefined);
}

function commonJsDefaultTarget(context: AnalyzerContext | undefined): string | undefined {
  if (!context) {
    return undefined;
  }

  const defaultExport = context.exports.find((item) => item.name === "default" || item.exportKind === "exportEquals");
  return defaultExport?.targetId ?? (defaultExport ? resolveExportTarget(defaultExport, context) : undefined);
}

function collectDeclarationSemantics(context: AnalyzerContext): void {
  for (const statement of context.sourceFile.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      const classId = context.localSymbols.get(statement.name.text);

      if (classId) {
        addClassHeritage(context, statement, classId);
        addClassConstructor(context, statement, classId);
        addTypeReferences(context, classId, statement.typeParameters, "USES", "type-parameter");
      }

      continue;
    }

    if (ts.isInterfaceDeclaration(statement)) {
      const interfaceId = context.localSymbols.get(statement.name.text);

      if (interfaceId) {
        addInterfaceHeritage(context, statement, interfaceId);
        addTypeReferences(context, interfaceId, statement.typeParameters, "USES", "type-parameter");
      }

      continue;
    }

    if (ts.isTypeAliasDeclaration(statement)) {
      const typeAliasId = context.localSymbols.get(statement.name.text);

      if (typeAliasId) {
        addTypeReferences(context, typeAliasId, statement.type, "USES", "type-alias");
        addTypeReferences(context, typeAliasId, statement.typeParameters, "USES", "type-parameter");
      }
    }
  }
}

function collectCalls(context: AnalyzerContext): void {
  for (const statement of context.sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.body && statement.name) {
      const ownerId = context.localSymbols.get(statement.name.text);
      if (ownerId) {
        collectFunctionLikeFacts(context, ownerId, statement, statement.body);
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer && isFunctionLikeInitializer(declaration.initializer)) {
          const ownerId = context.localSymbols.get(declaration.name.text);
          if (ownerId) {
            collectFunctionLikeFacts(context, ownerId, declaration.initializer, declaration.initializer.body);
          }
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(statement) && statement.name) {
      collectClassMethodCalls(context, statement, statement.name.text);
    }
  }

  for (const record of context.commonJsFunctions) {
    if (record.declaration.body) {
      collectFunctionLikeFacts(context, record.ownerId, record.declaration, record.declaration.body);
    }
  }

  for (const record of context.classExpressions) {
    collectClassMethodCalls(context, record.declaration, record.className);
  }
}

function collectClassMethodCalls(
  context: AnalyzerContext,
  declaration: ts.ClassLikeDeclaration,
  className: string,
): void {
  const classId = context.localSymbols.get(className);

  if (classId) {
    collectDecoratorArgumentFacts(context, classId, declaration);
  }

  for (const member of declaration.members) {
    const methodName = ts.isMethodDeclaration(member) ? propertyNameToString(member.name) : undefined;
    const methodId = methodName ? context.methodsByQualifiedName.get(`${className}.${methodName}`) : undefined;
    const memberOwnerId = methodId ?? classId;

    if (memberOwnerId) {
      collectDecoratorArgumentFacts(context, memberOwnerId, member);
    }

    if (methodId && ts.isMethodDeclaration(member) && member.body) {
      collectFunctionLikeFacts(context, methodId, member, member.body);
      continue;
    }

    const executableBody = findExecutableBody(member);

    if (classId && executableBody) {
      collectExecutableFacts(context, classId, executableBody, { includeCalls: true });
    }
  }
}

// Decorator arguments run on behalf of what they decorate, e.g. a permission callback on a route method.
function collectDecoratorArgumentFacts(context: AnalyzerContext, ownerId: string, node: ts.Node): void {
  const decoratedNodes = [node, ...(ts.isFunctionLike(node) ? node.parameters : [])];

  for (const decoratedNode of decoratedNodes) {
    const decorators = ts.canHaveDecorators(decoratedNode) ? ts.getDecorators(decoratedNode) ?? [] : [];

    for (const decorator of decorators) {
      const decoratorArguments = ts.isCallExpression(decorator.expression) ? decorator.expression.arguments : [];

      for (const argument of decoratorArguments) {
        collectExecutableFacts(context, ownerId, argument, { includeCalls: true });
      }
    }
  }
}

function findExecutableBody(member: ts.ClassElement): ts.Node | undefined {
  if (ts.isPropertyDeclaration(member)) {
    return member.initializer;
  }

  if (
    ts.isConstructorDeclaration(member) ||
    ts.isAccessor(member) ||
    ts.isMethodDeclaration(member) ||
    ts.isClassStaticBlockDeclaration(member)
  ) {
    return member.body;
  }

  return undefined;
}

function collectFunctionLikeFacts(
  context: AnalyzerContext,
  ownerId: string,
  declaration: ts.FunctionLikeDeclaration,
  body: ts.Node,
): void {
  addTypeReferences(context, ownerId, declaration.type, "RETURNS", "return-type");
  addTypeReferences(context, ownerId, declaration.typeParameters, "USES", "type-parameter");

  for (const parameter of declaration.parameters) {
    addTypeReferences(context, ownerId, parameter.type, "USES", "parameter-type");
  }

  collectExecutableFacts(context, ownerId, body, { includeCalls: true });
}

function collectModuleSemantics(context: AnalyzerContext): void {
  for (const statement of context.sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      continue;
    }

    collectExecutableFacts(context, context.moduleId, statement, { includeCalls: false });
  }
}

function collectExecutableFacts(
  context: AnalyzerContext,
  ownerId: string,
  root: ts.Node,
  _options: { readonly includeCalls: boolean },
): void {
  const scopedVariableTypes = new Map(context.variableTypes);
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      collectScopedVariableType(context, node, scopedVariableTypes);
    }

    if (ts.isNewExpression(node)) {
      const targetId = resolveExpressionTarget(context, node.expression);

      if (targetId && targetId !== ownerId) {
        context.creates.push({
          id: `tscreate:${stableHash(`${ownerId}|${targetId}|${node.getStart(context.sourceFile)}`)}`,
          ownerId,
          targetId,
          expression: node.expression.getText(context.sourceFile),
          file: context.relativeFile,
          span: sourceSpan(context.sourceFile, node, context.relativeFile),
        });
      }
    }

    if (ts.isCallExpression(node)) {
      const targetId = resolveCallTarget(context, node.expression, scopedVariableTypes);
      const call = callModel(context, ownerId, node, targetId);
      context.calls.push(call);
      recordCallSite(context, node, call);
    }

    if (ts.isThrowStatement(node) && node.expression) {
      const exception = thrownException(context, node.expression);

      if (exception) {
        context.throws.push({
          id: `tsthrow:${stableHash(`${ownerId}|${exception.exceptionName}|${node.getStart(context.sourceFile)}`)}`,
          ownerId,
          exceptionName: exception.exceptionName,
          targetId: exception.targetId,
          expression: node.expression.getText(context.sourceFile),
          file: context.relativeFile,
          span: sourceSpan(context.sourceFile, node, context.relativeFile),
          expressionSpan: sourceSpan(context.sourceFile, node.expression, context.relativeFile),
        });
      }
    }

    const environmentVariable = environmentVariableName(context.sourceFile, node);

    if (environmentVariable) {
      context.environmentAccesses.push({
        id: `tsenv:${stableHash(`${ownerId}|${environmentVariable}|${node.getStart(context.sourceFile)}`)}`,
        ownerId,
        name: environmentVariable,
        access: assignmentWritesNode(node) ? "write" : "read",
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, node, context.relativeFile),
      });
    }

    if (node !== root && isDeclaredOwner(context, node)) {
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(root);
}

// A call counts when it reaches a repository declaration, or when its callee is rooted at `this`/`super` or a
// name bound in the repository and the checker binds it to a repository file.
function recordCallSite(context: AnalyzerContext, node: ts.CallExpression, call: TypeScriptCall): void {
  const wasResolved = context.callSites.get(node)?.resolution === "resolved";
  const resolution = wasResolved ? "resolved" : classifyCall(context, node.expression, call.targetId);

  if (resolution) {
    context.callSites.set(node, { file: call.file, line: call.span.startLine, callee: call.expression, resolution });
  }
}

function classifyCall(
  context: AnalyzerContext,
  callee: ts.Expression,
  targetId: string | undefined,
): CallResolution | undefined {
  if (callsRepositoryCode(context, callee, targetId)) {
    return isRepositoryDeclaration(context, targetId) ? "resolved" : "unresolved";
  }

  const calledName = findCalledName(callee.getText(context.sourceFile));

  if (!calledName || !context.callableNames.has(calledName)) {
    return undefined;
  }

  // The target is matched by name, so `context.logger.audit` can point at an unrelated `logger` import.
  if (targetId && isImportBinding(context, findCalleeRoot(callee))) {
    return classifyPackageCall(context, targetId.slice("pkg:".length));
  }

  return mayReachRepositoryCallable(context, callee) ? "possible" : undefined;
}

// A workspace package is repository code. A name no manifest declares can be a path alias that did not resolve.
function classifyPackageCall(context: AnalyzerContext, packageName: string): CallResolution | undefined {
  if (context.manifests.packageNames.has(packageName)) {
    return "unresolved";
  }

  const isExternal = context.manifests.dependencyNames.has(packageName) || isBuiltin(packageName);
  return isExternal ? undefined : "possible";
}

// The checker found no declaration, one that holds whatever was destructured into it, or, for a member, one outside
// node_modules: repository source, or the built types of a workspace package.
function mayReachRepositoryCallable(context: AnalyzerContext, callee: ts.Expression): boolean {
  const declarations = symbolForCallExpression(context, callee)?.declarations ?? [];

  if (declarations.length === 0) {
    return true;
  }

  return declarations.some((declaration) => ts.isIdentifier(callee)
    ? ts.isBindingElement(declaration)
    : !normalizePath(declaration.getSourceFile().fileName).includes("/node_modules/"));
}

function callsRepositoryCode(context: AnalyzerContext, callee: ts.Expression, targetId: string | undefined): boolean {
  if (targetId) {
    return !targetId.startsWith("pkg:");
  }

  const root = findCalleeRoot(callee);
  const isThisOrSuper = root.kind === ts.SyntaxKind.ThisKeyword || root.kind === ts.SyntaxKind.SuperKeyword;
  const isRepositoryRoot = isThisOrSuper
    ? root !== callee
    : ts.isIdentifier(root) && isRepositoryBinding(context, root.text);

  return isRepositoryRoot && bindsToRepositoryFile(context, callee);
}

function findCalleeRoot(callee: ts.Expression): ts.Expression {
  let root = callee;

  while (ts.isPropertyAccessExpression(root) || ts.isNonNullExpression(root)) {
    root = root.expression;
  }

  return root;
}

function isImportBinding(context: AnalyzerContext, root: ts.Expression): boolean {
  if (!ts.isIdentifier(root) || !context.importedIdentifiers.has(root.text)) {
    return false;
  }

  const declarations = context.checker.getSymbolAtLocation(root)?.declarations ?? [];
  return !declarations.some((declaration) => ts.findAncestor(declaration, ts.isFunctionLike));
}

function isRepositoryBinding(context: AnalyzerContext, name: string): boolean {
  const importedId = context.importedIdentifiers.get(name);
  return context.localSymbols.has(name) || (importedId !== undefined && !importedId.startsWith("pkg:"));
}

function bindsToRepositoryFile(context: AnalyzerContext, callee: ts.Expression): boolean {
  const symbol = symbolForCallExpression(context, callee);
  const declarations = symbol ? aliasedSymbol(context, symbol).declarations ?? [] : [];

  return declarations.some((declaration) =>
    context.projectFiles.has(toRelativePath(context.root, declaration.getSourceFile().fileName)) &&
    !holdsPassedInCallable(declaration),
  );
}

// A property or parameter that is not given a function in place calls whatever was passed in, so its target is unknown.
function holdsPassedInCallable(declaration: ts.Declaration): boolean {
  if (
    ts.isPropertyDeclaration(declaration) ||
    ts.isPropertyAssignment(declaration) ||
    ts.isVariableDeclaration(declaration)
  ) {
    return !(declaration.initializer && isFunctionLikeInitializer(declaration.initializer));
  }

  return (
    ts.isPropertySignature(declaration) ||
    ts.isParameter(declaration) ||
    ts.isShorthandPropertyAssignment(declaration)
  );
}

function isRepositoryDeclaration(context: AnalyzerContext, targetId: string | undefined): boolean {
  const kind = targetId ? context.symbols.get(targetId)?.kind : undefined;
  return kind !== undefined && kind !== "Module";
}

function callModel(
  context: AnalyzerContext,
  ownerId: string,
  node: ts.CallExpression,
  targetId: string | undefined,
): TypeScriptCall {
  const calleeName = expressionDisplayName(context.sourceFile, node.expression);
  const property = ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;

  return withOptionalProperties({
    id: `tscall:${stableHash(`${context.relativeFile}|${ownerId}|${node.getStart(context.sourceFile)}|${node.expression.getText(context.sourceFile)}`)}`,
    file: context.relativeFile,
    ownerId,
    expression: node.expression.getText(context.sourceFile),
    arguments: node.arguments.filter(ts.isExpression).map((argument) => expressionModel(context.sourceFile, argument)),
    span: sourceSpan(context.sourceFile, node, context.relativeFile),
  }, {
    calleeName,
    receiverName: property ? rootIdentifierName(property.expression) : undefined,
    methodName: property?.name.text,
    targetId,
  });
}

function addClassHeritage(context: AnalyzerContext, declaration: ts.ClassDeclaration, classId: string): void {
  for (const clause of declaration.heritageClauses ?? []) {
    const relationship = clause.token === ts.SyntaxKind.ExtendsKeyword ? "EXTENDS" : "IMPLEMENTS";

    for (const type of clause.types) {
      const targetId = resolveExpressionTarget(context, type.expression);

      if (!targetId || targetId === classId) {
        continue;
      }

      context.heritage.push({
        id: `tsheritage:${stableHash(`${relationship}|${classId}|${targetId}`)}`,
        from: classId,
        to: targetId,
        relationship,
        name: type.expression.getText(context.sourceFile),
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, type, context.relativeFile),
      });
    }
  }
}

function addInterfaceHeritage(context: AnalyzerContext, declaration: ts.InterfaceDeclaration, interfaceId: string): void {
  for (const clause of declaration.heritageClauses ?? []) {
    for (const type of clause.types) {
      const targetId = resolveExpressionTarget(context, type.expression);

      if (!targetId || targetId === interfaceId) {
        continue;
      }

      context.heritage.push({
        id: `tsheritage:${stableHash(`EXTENDS|${interfaceId}|${targetId}`)}`,
        from: interfaceId,
        to: targetId,
        relationship: "EXTENDS",
        name: type.expression.getText(context.sourceFile),
        file: context.relativeFile,
        span: sourceSpan(context.sourceFile, type, context.relativeFile),
      });
    }
  }
}

function addClassConstructor(context: AnalyzerContext, declaration: ts.ClassDeclaration, classId: string): void {
  const className = declaration.name?.text;

  if (!className) {
    return;
  }

  for (const member of declaration.members) {
    if (!ts.isConstructorDeclaration(member)) {
      continue;
    }

    const parameters = member.parameters.map((parameter): TypeScriptConstructorParameter => {
      const typeName = parameter.type?.getText(context.sourceFile);
      const targetIds = parameter.type ? resolveTypeTargets(context, parameter.type) : [];
      const decorators = addDecorators(context, parameter, classId, "Parameter");

      return withOptionalProperties({
        name: parameter.name.getText(context.sourceFile),
        targetIds,
        decorators,
        span: sourceSpan(context.sourceFile, parameter, context.relativeFile),
      }, {
        typeName,
      });
    });

    context.constructors.push({
      id: `tsconstructor:${stableHash(`${context.relativeFile}|${classId}|${member.getStart(context.sourceFile)}`)}`,
      classId,
      className,
      file: context.relativeFile,
      span: sourceSpan(context.sourceFile, member, context.relativeFile),
      parameters,
    });
  }
}

function addTypeReferences(
  context: AnalyzerContext,
  ownerId: string,
  nodeOrNodes: ts.Node | ts.NodeArray<ts.Node> | undefined,
  relationship: Extract<RelationshipType, "RETURNS" | "USES">,
  usage: string,
): void {
  if (!nodeOrNodes) {
    return;
  }

  const nodes = Array.isArray(nodeOrNodes) ? nodeOrNodes : [nodeOrNodes];

  for (const node of nodes) {
    const visit = (child: ts.Node): void => {
      if (ts.isTypeReferenceNode(child)) {
        const targetId = resolveTypeTarget(context, child.typeName);

        if (targetId && targetId !== ownerId) {
          context.types.push({
            id: `tstype:${stableHash(`${relationship}|${ownerId}|${targetId}|${usage}|${child.getStart(context.sourceFile)}`)}`,
            from: ownerId,
            to: targetId,
            relationship,
            usage,
            name: child.typeName.getText(context.sourceFile),
            file: context.relativeFile,
            span: sourceSpan(context.sourceFile, child, context.relativeFile),
          });
        }
      }

      ts.forEachChild(child, visit);
    };

    visit(node);
  }
}

function resolveTypeTargets(context: AnalyzerContext, node: ts.Node): readonly string[] {
  const targets = new Set<string>();
  const visit = (child: ts.Node): void => {
    if (ts.isTypeReferenceNode(child)) {
      const targetId = resolveTypeTarget(context, child.typeName);

      if (targetId) {
        targets.add(targetId);
      }
    }

    ts.forEachChild(child, visit);
  };

  visit(node);
  return [...targets].sort();
}

function resolveCallTarget(
  context: AnalyzerContext,
  expression: ts.Expression,
  variableTypes: ReadonlyMap<string, string>,
): string | undefined {
  const callee = expressionDisplayName(context.sourceFile, expression);

  if (!callee) {
    return undefined;
  }

  // `this.run()` displays as `run`; it must not match a module-level `run`.
  const isReceiverDropped = ts.isPropertyAccessExpression(expression) && !callee.includes(".");
  const local = isReceiverDropped ? undefined : context.localSymbols.get(callee) ?? context.importedIdentifiers.get(callee);

  if (local) {
    return local;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const receiverName = expressionDisplayName(context.sourceFile, expression.expression);
    const methodName = expression.name.text;
    const receiverType = receiverName ? variableTypes.get(receiverName) : undefined;

    const workspacePackageId = context.workspaceBindings.get(rootIdentifierName(expression.expression) ?? "");

    if (workspacePackageId) {
      return resolveWorkspaceMember(context, expression, workspacePackageId);
    }

    if (receiverName) {
      const importedReceiver = context.importedIdentifiers.get(receiverName) ??
        context.importedIdentifiers.get(unqualifiedName(receiverName)) ??
        context.importedIdentifiers.get(rootIdentifierName(expression.expression) ?? "");

      if (importedReceiver?.startsWith("pkg:")) {
        return importedReceiver;
      }
    }

    const receiverMethodId = receiverType
      ? context.projectMethodsByQualifiedName.get(`${receiverType}.${methodName}`)
      : undefined;

    if (receiverMethodId) {
      return receiverMethodId;
    }
  }

  return context.methodsByQualifiedName.get(callee) ??
    context.projectMethodsByQualifiedName.get(callee) ??
    resolveCallTargetBySymbol(context, expression);
}

// The package stands in for a member that is repository code without a node, or that the checker cannot find.
function resolveWorkspaceMember(
  context: AnalyzerContext,
  expression: ts.PropertyAccessExpression,
  packageId: string,
): string | undefined {
  const symbol = symbolForCallExpression(context, expression);
  const declarations = symbol?.declarations ?? [];

  if (!symbol || declarations.length === 0) {
    return packageId;
  }

  const isInRepository = declarations.some((declaration) =>
    context.projectFiles.has(toRelativePath(context.root, declaration.getSourceFile().fileName)));
  return resolveSymbolTarget(context, symbol) ?? (isInRepository ? packageId : undefined);
}

function resolveCallTargetBySymbol(context: AnalyzerContext, expression: ts.Expression): string | undefined {
  if (!ts.isPropertyAccessExpression(expression)) {
    return undefined;
  }

  const symbol = symbolForCallExpression(context, expression);
  return symbol ? resolveSymbolTarget(context, symbol) : undefined;
}

function symbolForCallExpression(context: AnalyzerContext, expression: ts.Expression): ts.Symbol | undefined {
  if (ts.isPropertyAccessExpression(expression)) {
    return context.checker.getSymbolAtLocation(expression.name);
  }

  return context.checker.getSymbolAtLocation(expression);
}

function resolveSymbolTarget(context: AnalyzerContext, symbol: ts.Symbol): string | undefined {
  return declarationTargetId(context, aliasedSymbol(context, symbol))
    ?? declarationTargetId(context, symbol);
}

function aliasedSymbol(context: AnalyzerContext, symbol: ts.Symbol): ts.Symbol {
  if ((symbol.flags & ts.SymbolFlags.Alias) === 0) {
    return symbol;
  }

  try {
    return context.checker.getAliasedSymbol(symbol);
  } catch {
    return symbol;
  }
}

function declarationTargetId(context: AnalyzerContext, symbol: ts.Symbol): string | undefined {
  for (const declaration of symbol.declarations ?? []) {
    const targetId = context.declarationIds.get(declaration);

    if (targetId) {
      return targetId;
    }
  }

  return undefined;
}

function resolveExpressionTarget(context: AnalyzerContext, expression: ts.Expression): string | undefined {
  const name = expressionDisplayName(context.sourceFile, expression);

  if (!name) {
    return undefined;
  }

  return (
    context.localSymbols.get(name) ??
    context.importedIdentifiers.get(name) ??
    context.localSymbols.get(unqualifiedName(name)) ??
    context.importedIdentifiers.get(unqualifiedName(name))
  );
}

function resolveTypeTarget(context: AnalyzerContext, typeName: ts.EntityName): string | undefined {
  const name = typeName.getText(context.sourceFile);

  return (
    context.localSymbols.get(name) ??
    context.importedIdentifiers.get(name) ??
    context.localSymbols.get(unqualifiedName(name)) ??
    context.importedIdentifiers.get(unqualifiedName(name))
  );
}

function collectScopedVariableType(
  context: AnalyzerContext,
  declaration: ts.VariableDeclaration,
  target: Map<string, string>,
): void {
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer || !ts.isNewExpression(declaration.initializer)) {
    return;
  }

  const className = unqualifiedName(expressionDisplayName(context.sourceFile, declaration.initializer.expression) ?? "");

  if (className) {
    target.set(declaration.name.text, className);
  }
}

function thrownException(
  context: AnalyzerContext,
  expression: ts.Expression,
): { readonly exceptionName: string; readonly targetId?: string | undefined } | undefined {
  if (!ts.isNewExpression(expression)) {
    return undefined;
  }

  const targetId = resolveExpressionTarget(context, expression.expression);
  const exceptionName = unqualifiedName(expressionDisplayName(context.sourceFile, expression.expression) ?? "");

  if (!exceptionName) {
    return undefined;
  }

  return withOptionalProperties({ exceptionName }, { targetId });
}

function environmentVariableName(sourceFile: ts.SourceFile, node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isProcessEnvExpression(node.expression)) {
    return node.name.text;
  }

  if (ts.isElementAccessExpression(node) && isProcessEnvExpression(node.expression)) {
    const argument = node.argumentExpression;
    return argument && ts.isStringLiteral(argument) ? argument.text : undefined;
  }

  if (ts.isPropertyAccessExpression(node) && isImportMetaEnvExpression(node.expression)) {
    return node.name.text;
  }

  return undefined;
}

function isProcessEnvExpression(expression: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "env" &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "process"
  );
}

function isImportMetaEnvExpression(expression: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "env" &&
    ts.isMetaProperty(expression.expression) &&
    expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

function assignmentWritesNode(node: ts.Node): boolean {
  const parent = node.parent;
  return Boolean(parent && ts.isBinaryExpression(parent) && parent.left === node && isAssignmentOperator(parent.operatorToken.kind));
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function importDetails(declaration: ts.ImportDeclaration): ImportDetails {
  const importClause = declaration.importClause;
  const namedBindings = importClause?.namedBindings;
  const specifier = moduleSpecifierText(declaration.moduleSpecifier) ?? declaration.moduleSpecifier.getText();
  const namedBindingsList = namedBindings && ts.isNamedImports(namedBindings)
    ? namedBindings.elements
        .map((element): TypeScriptImportBinding => ({
          localName: element.name.text,
          importedName: element.propertyName?.text ?? element.name.text,
          typeOnly: element.isTypeOnly,
        }))
        .sort(compareImportBindings)
    : [];

  return withOptionalProperties({
    specifier,
    importKind: importClause?.isTypeOnly ? "type" as const : "value" as const,
    namedBindings: namedBindingsList,
    sideEffectOnly: !importClause,
  }, {
    defaultBinding: importClause?.name?.text,
    namespaceBinding: namedBindings && ts.isNamespaceImport(namedBindings) ? namedBindings.name.text : undefined,
  });
}

function importKey(details: ImportDetails): string {
  return [
    details.specifier,
    details.importKind,
    details.defaultBinding ?? "",
    details.namespaceBinding ?? "",
    details.namedBindings.map(importBindingText).join(","),
    String(details.sideEffectOnly),
  ].join("|");
}

function importBindingText(binding: TypeScriptImportBinding): string {
  const base = binding.importedName === binding.localName
    ? binding.localName
    : `${binding.importedName} as ${binding.localName}`;

  return binding.typeOnly ? `type ${base}` : base;
}

function commonJsRequire(expression: ts.Expression): CommonJsRequire | undefined {
  if (ts.isParenthesizedExpression(expression)) {
    return commonJsRequire(expression.expression);
  }

  if (ts.isCallExpression(expression)) {
    const firstArgument = expression.arguments[0];

    if (
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "require" &&
      expression.arguments.length === 1 &&
      firstArgument &&
      ts.isStringLiteralLike(firstArgument)
    ) {
      return { specifier: firstArgument.text };
    }

    return commonJsRequire(expression.expression);
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const required = commonJsRequire(expression.expression);
    return required ? { ...required, importedName: expression.name.text } : undefined;
  }

  if (ts.isElementAccessExpression(expression)) {
    const required = commonJsRequire(expression.expression);
    const argument = expression.argumentExpression;
    return required && argument && ts.isStringLiteralLike(argument)
      ? { ...required, importedName: argument.text }
      : required;
  }

  return undefined;
}

function dynamicImportSpecifier(expression: ts.CallExpression): string | undefined {
  const firstArgument = expression.arguments[0];
  return expression.expression.kind === ts.SyntaxKind.ImportKeyword && firstArgument && ts.isStringLiteralLike(firstArgument)
    ? firstArgument.text
    : undefined;
}

function commonJsExportTarget(expression: ts.Expression): CommonJsExportTarget | undefined {
  const path = expressionPath(expression);

  if (path.length === 2 && path[0] === "module" && path[1] === "exports") {
    return { name: "default", exportKind: "exportEquals" };
  }

  if (path.length === 2 && path[0] === "exports") {
    return { name: path[1] ?? "default", exportKind: "value" };
  }

  if (path.length === 3 && path[0] === "module" && path[1] === "exports") {
    return { name: path[2] ?? "default", exportKind: "value" };
  }

  return undefined;
}

function expressionPath(expression: ts.Expression): readonly string[] {
  if (ts.isIdentifier(expression)) {
    return [expression.text];
  }

  if (ts.isPropertyAccessExpression(expression)) {
    return [...expressionPath(expression.expression), expression.name.text];
  }

  if (ts.isElementAccessExpression(expression)) {
    const argument = expression.argumentExpression;
    return argument && ts.isStringLiteralLike(argument)
      ? [...expressionPath(expression.expression), argument.text]
      : [];
  }

  return [];
}

function resolveImport(
  context: AnalyzerContext,
  relativeFiles: ReadonlySet<string>,
  specifier: string,
): Pick<TypeScriptImport, "targetFile" | "targetId" | "targetKind" | "targetName" | "unresolved"> {
  const resolvedModule = ts.resolveModuleName(
    specifier,
    context.absoluteFile,
    context.compilerOptions,
    ts.sys,
  ).resolvedModule;
  const resolvedFile = resolvedModule && !resolvedModule.isExternalLibraryImport
    ? toRelativePath(context.root, resolvedModule.resolvedFileName)
    : undefined;

  if (resolvedFile && relativeFiles.has(resolvedFile)) {
    return {
      targetId: createNodeId({ type: "Module", name: resolvedFile }),
      targetKind: "Module",
      targetName: resolvedFile,
      targetFile: resolvedFile,
    };
  }

  // TypeScript resolved it to a real file that exists on disk but isn't in
  // our analyzed source set (e.g. .json, .css, generated .d.ts).  This is a
  // valid import — not broken.
  if (resolvedFile && ts.sys.fileExists(resolve(context.root, resolvedFile))) {
    return {
      targetId: createNodeId({ type: "Module", name: resolvedFile }),
      targetKind: "Module",
      targetName: resolvedFile,
      targetFile: resolvedFile,
    };
  }

  if (!specifier.startsWith(".")) {
    const packageName = packageNameFromSpecifier(specifier);
    return withOptionalProperties({
      targetId: createNodeId({ type: "Package", name: packageName }),
      targetKind: "Package" as const,
      targetName: packageName,
    }, {
      targetFile: context.workspacePackages.findEntry(specifier, context.relativeFile, resolvedModule?.resolvedFileName),
    });
  }

  const base = normalizePath(relative(context.root, resolve(dirname(context.absoluteFile), specifier)));
  const candidates = [
    base,
    ...ECMASCRIPT_SOURCE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...ECMASCRIPT_SOURCE_EXTENSIONS.map((extension) => `${base}/index${extension}`),
    // JSON and other non-source imports (resolveJsonModule, css modules, etc.)
    ...NON_SOURCE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...(ECMASCRIPT_SOURCE_EXTENSIONS.some((extension) => base.endsWith(extension))
      ? ECMASCRIPT_SOURCE_EXTENSIONS.map((extension) => `${base.slice(0, base.lastIndexOf("."))}${extension}`)
      : []),
  ].map(normalizePath);
  const targetFile = candidates.find((candidate) => relativeFiles.has(candidate));

  if (targetFile) {
    return {
      targetId: createNodeId({ type: "Module", name: targetFile }),
      targetKind: "Module",
      targetName: targetFile,
      targetFile,
    };
  }

  // Check if any candidate physically exists on disk even though it's not an
  // analyzed source file (e.g. .json fixtures, .css modules, generated files).
  const existsOnDisk = candidates.find((candidate) =>
    ts.sys.fileExists(resolve(context.root, candidate)),
  );
  if (existsOnDisk) {
    return {
      targetId: createNodeId({ type: "Module", name: existsOnDisk }),
      targetKind: "Module",
      targetName: existsOnDisk,
      targetFile: existsOnDisk,
    };
  }

  return {
    targetId: createNodeId({ type: "Module", name: base }),
    targetKind: "Module",
    targetName: base,
    targetFile: base,
    unresolved: true,
  };
}

function functionMetadata(node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction): JsonObject {
  return {
    async: hasModifier(node, ts.SyntaxKind.AsyncKeyword),
    generator: ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ? Boolean(node.asteriskToken) : false,
    exported: isExported(node),
    default: isDefaultExport(node),
    parameters: node.parameters.length,
    typeParameters: node.typeParameters?.length ?? 0,
    declarationKind: ts.isArrowFunction(node) ? "arrow" : "function",
  };
}

function classMetadata(node: ts.ClassLikeDeclaration): JsonObject {
  return {
    abstract: hasModifier(node, ts.SyntaxKind.AbstractKeyword),
    exported: isExported(node),
    default: isDefaultExport(node),
    typeParameters: node.typeParameters?.length ?? 0,
    declarationKind: "class",
  };
}

function methodMetadata(node: ts.MethodDeclaration): JsonObject {
  return {
    async: hasModifier(node, ts.SyntaxKind.AsyncKeyword),
    static: hasModifier(node, ts.SyntaxKind.StaticKeyword),
    abstract: hasModifier(node, ts.SyntaxKind.AbstractKeyword),
    parameters: node.parameters.length,
    typeParameters: node.typeParameters?.length ?? 0,
    declarationKind: "method",
  };
}

function interfaceMetadata(node: ts.InterfaceDeclaration): JsonObject {
  return {
    exported: isExported(node),
    default: false,
    typeParameters: node.typeParameters?.length ?? 0,
    declarationKind: "interface",
  };
}

function typeAliasMetadata(node: ts.TypeAliasDeclaration): JsonObject {
  return {
    exported: isExported(node),
    default: false,
    typeParameters: node.typeParameters?.length ?? 0,
    declarationKind: "type-alias",
    union: ts.isUnionTypeNode(node.type),
    intersection: ts.isIntersectionTypeNode(node.type),
    mapped: ts.isMappedTypeNode(node.type),
    conditional: ts.isConditionalTypeNode(node.type),
  };
}

function enumMetadata(node: ts.EnumDeclaration): JsonObject {
  return {
    exported: isExported(node),
    default: false,
    const: hasModifier(node, ts.SyntaxKind.ConstKeyword),
    members: node.members.length,
    declarationKind: "enum",
  };
}

function decoratorArguments(decorator: ts.Decorator, sourceFile: ts.SourceFile): readonly TypeScriptExpression[] {
  return ts.isCallExpression(decorator.expression)
    ? decorator.expression.arguments.filter(ts.isExpression).map((argument) => expressionModel(sourceFile, argument))
    : [];
}

function expressionModel(sourceFile: ts.SourceFile, expression: ts.Expression): TypeScriptExpression {
  return withOptionalProperties({
    text: expression.getText(sourceFile),
    kind: ts.SyntaxKind[expression.kind] ?? "Unknown",
  }, {
    name: expressionDisplayName(sourceFile, expression),
    literal: literalValue(sourceFile, expression),
  });
}

function literalValue(sourceFile: ts.SourceFile, expression: ts.Expression): string | undefined {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression) || ts.isNumericLiteral(expression)) {
    return expression.text;
  }

  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  if (ts.isObjectLiteralExpression(expression) || ts.isArrayLiteralExpression(expression)) {
    return expression.getText(sourceFile);
  }

  return undefined;
}

function expressionDisplayName(sourceFile: ts.SourceFile, expression: ts.Node): string | undefined {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const left = expressionDisplayName(sourceFile, expression.expression);
    return left ? `${left}.${expression.name.text}` : expression.name.text;
  }

  if (ts.isCallExpression(expression)) {
    return expressionDisplayName(sourceFile, expression.expression);
  }

  if (ts.isNewExpression(expression)) {
    return expressionDisplayName(sourceFile, expression.expression);
  }

  return undefined;
}

function rootIdentifierName(expression: ts.Node): string | undefined {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    return rootIdentifierName(expression.expression);
  }

  if (ts.isCallExpression(expression)) {
    return rootIdentifierName(expression.expression);
  }

  return undefined;
}

function collectSyntacticDiagnostics(root: string, sourceDiagnostics: readonly ts.Diagnostic[], diagnostics: SoftwareGraphDiagnostic[]): void {
  for (const item of sourceDiagnostics) {
    diagnostics.push(diagnostic({
      code: `TYPESCRIPT_${item.code}`,
      severity: diagnosticSeverity(item.category),
      message: ts.flattenDiagnosticMessageText(item.messageText, "\n"),
      span: diagnosticSpan(root, item),
    metadata: {
      parser: TYPESCRIPT_ANALYZER_NAME,
      analyzer: TYPESCRIPT_ANALYZER_NAME,
      category: ts.DiagnosticCategory[item.category] ?? "Unknown",
    },
    }));
  }
}

function diagnostic(input: {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly span?: SourceSpan | undefined;
  readonly metadata?: JsonObject | undefined;
}): SoftwareGraphDiagnostic {
  return {
    id: createDiagnosticId(input.code, input.message, input.span?.file ?? ""),
    code: input.code,
    severity: input.severity,
    message: input.message,
    span: input.span,
    metadata: input.metadata,
  };
}

function diagnosticSpan(root: string, item: ts.Diagnostic): SourceSpan | undefined {
  if (!item.file || item.start === undefined) {
    return undefined;
  }

  const start = item.file.getLineAndCharacterOfPosition(item.start);
  const end = item.file.getLineAndCharacterOfPosition(item.start + (item.length ?? 0));

  return {
    file: toRelativePath(root, item.file.fileName),
    startLine: start.line + 1,
    startColumn: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
  };
}

function sourceSpan(sourceFile: ts.SourceFile, node: ts.Node, relativeFile: string): SourceSpan {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());

  return {
    file: relativeFile,
    startLine: start.line + 1,
    startColumn: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
  };
}

function replaceImport(context: AnalyzerContext, id: string, replacement: TypeScriptImport): void {
  const index = context.imports.findIndex((item) => item.id === id);

  if (index >= 0) {
    context.imports[index] = replacement;
  }
}

function replaceExport(context: AnalyzerContext, id: string, replacement: TypeScriptExport): void {
  const index = context.exports.findIndex((item) => item.id === id);

  if (index >= 0) {
    context.exports[index] = replacement;
  }
}

/** The model in its canonical order, as written to semantic-model.json. */
export function normalizeTypeScriptProject(project: TypeScriptProject): TypeScriptProject {
  return {
    ...project,
    files: [...project.files].sort(compareSourceFiles),
    sourceFiles: [...project.sourceFiles].sort(compareSourceFiles),
    symbols: [...project.symbols].sort(compareSymbols),
    classes: [...project.classes].sort(compareById),
    interfaces: [...project.interfaces].sort(compareById),
    functions: [...project.functions].sort(compareById),
    methods: [...project.methods].sort(compareById),
    variables: [...project.variables].sort(compareById),
    enums: [...project.enums].sort(compareById),
    namespaces: [...project.namespaces].sort(compareById),
    imports: [...project.imports].sort(compareById),
    exports: [...project.exports].sort(compareById),
    calls: [...project.calls].sort(compareById),
    decorators: [...project.decorators].sort(compareById),
    types: [...project.types].sort(compareById),
    heritage: [...project.heritage].sort(compareById),
    constructors: [...project.constructors].sort(compareById),
    creates: [...project.creates].sort(compareById),
    throws: [...project.throws].sort(compareById),
    environmentAccesses: [...project.environmentAccesses].sort(compareById),
    diagnostics: [...project.diagnostics].sort((left, right) => compareCodeUnits(left.id, right.id)),
  };
}

function addSymbol(context: AnalyzerContext, symbol: TypeScriptSymbol): void {
  if (!context.symbols.has(symbol.id)) {
    context.symbols.set(symbol.id, symbol);
  }
}

function listSourceFiles(root: string, allowJavaScript: boolean): readonly string[] {
  const ignored = new Set([
    ".artifacts",
    ".cache",
    ".expo",
    ".git",
    ".next",
    ".nuxt",
    ".ontoly",
    ".svelte-kit",
    ".turbo",
    ".vite",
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
    "work",
  ]);
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => compareCodeUnits(left.name, right.name))) {
      if (ignored.has(entry.name)) {
        continue;
      }

      const absolute = join(directory, entry.name);

      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile() && isSupportedSourcePath(absolute, allowJavaScript)) {
        files.push(toRelativePath(root, absolute));
      }
    }
  };

  if (statSync(root).isDirectory()) {
    visit(root);
  }

  return files.sort();
}

function loadProjectCompilerOptions(root: string, overrides?: ts.CompilerOptions | undefined): ts.CompilerOptions {
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.build.json")
    ?? ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json")
    ?? ts.findConfigFile(root, ts.sys.fileExists, "jsconfig.json");
  const options = configPath ? readCompilerOptionsFromConfig(configPath) : {};

  return {
    ...options,
    ...(overrides ?? {}),
  };
}

function readCompilerOptionsFromConfig(configPath: string): ts.CompilerOptions {
  const config = ts.readConfigFile(configPath, ts.sys.readFile);

  if (config.error || !config.config) {
    return {};
  }

  // Only the options are used, so the files the config includes are not listed: that walks its whole directory.
  const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] };
  const parsed = ts.parseJsonConfigFileContent(config.config, host, dirname(configPath));
  return parsed.options;
}

function createTsConfigResolver(root: string, globalOptions: ts.CompilerOptions): (fileDir: string) => ts.CompilerOptions {
  const cache = new Map<string, ts.CompilerOptions>();
  const resolvedRoot = resolve(root);

  return (fileDir: string): ts.CompilerOptions => {
    const cached = cache.get(fileDir);
    if (cached) return cached;

    let dir = resolve(fileDir);
    while (dir.startsWith(resolvedRoot)) {
      const dirCached = cache.get(dir);
      if (dirCached) {
        cache.set(fileDir, dirCached);
        return dirCached;
      }

      const configPath = ts.findConfigFile(dir, ts.sys.fileExists, "tsconfig.build.json")
        ?? ts.findConfigFile(dir, ts.sys.fileExists, "tsconfig.json");
      if (configPath) {
        const options = { ...readCompilerOptionsFromConfig(configPath) };
        cache.set(fileDir, options);
        cache.set(dir, options);
        return options;
      }

      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    cache.set(fileDir, globalOptions);
    return globalOptions;
  };
}

function declarationName(name: ts.Identifier | undefined, node: ts.Node): string | undefined {
  if (name) {
    return name.text;
  }

  return isDefaultExport(node) ? "default" : undefined;
}

function symbolExportKind(
  node: ts.Node,
  normalKind: Extract<TypeScriptExport["exportKind"], "type" | "value">,
): TypeScriptExport["exportKind"] | undefined {
  if (isDefaultExport(node)) {
    return "default";
  }

  return isExported(node) ? normalKind : undefined;
}

function moduleSpecifierText(node: ts.Expression | undefined): string | undefined {
  return node && ts.isStringLiteral(node) ? node.text : undefined;
}

function isSupportedSourcePath(path: string, allowJavaScript: boolean): boolean {
  const normalized = normalizePath(path).toLowerCase();

  if (normalized.endsWith(".d.ts") || normalized.endsWith(".d.mts") || normalized.endsWith(".d.cts")) {
    return false;
  }

  if (TYPESCRIPT_SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension))) {
    return true;
  }

  return allowJavaScript && JAVASCRIPT_SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension));
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind));
}

function isExported(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

function isDefaultExport(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.DefaultKeyword);
}

function isFunctionLikeInitializer(node: ts.Expression): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

// Declared functions, methods and classes own their facts; anonymous callbacks belong to the enclosing owner.
function isDeclaredOwner(context: AnalyzerContext, node: ts.Node): boolean {
  if (!isFunctionLikeNode(node) && !ts.isClassLike(node)) {
    return false;
  }

  const declaringVariable = ts.isVariableDeclaration(node.parent) ? node.parent : undefined;
  return context.declarationIds.has(node) || (declaringVariable !== undefined && context.declarationIds.has(declaringVariable));
}

function isFunctionLikeNode(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function propertyNameToString(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }

  return undefined;
}

function unqualifiedName(name: string): string {
  return name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
}

function diagnosticSeverity(category: ts.DiagnosticCategory): DiagnosticSeverity {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return "error";
    case ts.DiagnosticCategory.Warning:
      return "warning";
    default:
      return "info";
  }
}

function toRelativePath(root: string, file: string): string {
  return normalizePath(relative(resolve(root), isAbsolute(file) ? file : resolve(root, file)));
}

function dedupeDiagnostics(diagnostics: readonly SoftwareGraphDiagnostic[]): readonly SoftwareGraphDiagnostic[] {
  return [...new Map(diagnostics.map((item) => [item.id, item] as const)).values()];
}

function compareSourceFiles(left: TypeScriptSourceFile, right: TypeScriptSourceFile): number {
  return compareCodeUnits(left.id, right.id);
}

function compareSymbols(left: TypeScriptSymbol, right: TypeScriptSymbol): number {
  return compareCodeUnits(left.id, right.id);
}

function compareById(left: { readonly id: string }, right: { readonly id: string }): number {
  return compareCodeUnits(left.id, right.id);
}

function compareImportBindings(left: TypeScriptImportBinding, right: TypeScriptImportBinding): number {
  return compareCodeUnits(importBindingText(left), importBindingText(right));
}

function withOptionalProperties<T extends object, O extends object>(target: T, optional: O): T & O {
  return {
    ...target,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  } as T & O;
}
