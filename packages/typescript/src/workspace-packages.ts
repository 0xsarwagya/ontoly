import { isBuiltin } from "node:module";
import { dirname, extname, join, relative } from "node:path";
import { normalizePath } from "@0xsarwagya/ontoly-core";
import ts from "typescript";
import { findPackageEntry, type PackageManifest } from "./package-entries";
import { isWorkspaceMember, listMemberPatterns, type WorkspaceManifest } from "./workspace-members";

const LOCAL_RANGE_PATTERN = /^(workspace|file|link|portal):|^\*?$/;
const VERSION_PATTERN = /^[\^~=v\s]*(\d+)(?:\.(\d+))?/;

interface RepositoryManifest extends PackageManifest, WorkspaceManifest {
  readonly dependencies?: unknown;
  readonly devDependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly optionalDependencies?: unknown;
}

interface WorkspacePackage {
  readonly directory: string;
  readonly manifest: RepositoryManifest;
}

interface Workspace {
  readonly directory: string;
  readonly packagesByName: ReadonlyMap<string, WorkspacePackage>;
}

type ReadFile = (relativePath: string) => string | undefined;

/** Finds the source file behind an import of a package that is a member of a workspace in the repository, built or not. */
export class WorkspacePackages {
  private readonly manifestsByDirectory: ReadonlyMap<string, RepositoryManifest>;
  private readonly workspaces: readonly Workspace[];
  private readonly sourcesByStem: ReadonlyMap<string, string>;
  private readonly entriesByPackage = new Map<string, string | undefined>();

  constructor(files: Iterable<string>, readFile: ReadFile) {
    const sources = [...files];
    this.manifestsByDirectory = readManifests(sources, readFile);
    this.workspaces = findWorkspaces(this.manifestsByDirectory, readFile);
    this.sourcesByStem = indexByStem(sources);
  }

  /** Changes when a manifest that decides an entry point changes. */
  get manifests(): readonly unknown[] {
    return [
      this.workspaces.map(({ directory, packagesByName }) => [directory, [...packagesByName.keys()]]),
      this.workspaces.length > 0 ? [...this.manifestsByDirectory] : [],
    ];
  }

  /**
   * The repository-relative source file `specifier` enters when `importer` imports it, unless `resolvedFile` shows
   * it is an installed package.
   */
  findEntry(specifier: string, importer: string, resolvedFile?: string): string | undefined {
    if (specifier.startsWith(".") || isBuiltin(specifier) || resolvedFile?.includes("/node_modules/")) {
      return undefined;
    }

    const name = packageNameFromSpecifier(specifier);
    const workspacePackage = this.findPackage(name, importer);

    if (!workspacePackage || !this.isLinked(name, importer, workspacePackage)) {
      return undefined;
    }

    const key = `${workspacePackage.directory}\0${specifier}`;

    if (!this.entriesByPackage.has(key)) {
      this.entriesByPackage.set(key, this.resolveEntry(workspacePackage, `.${specifier.slice(name.length)}`));
    }

    return this.entriesByPackage.get(key);
  }

  private findPackage(name: string, importer: string): WorkspacePackage | undefined {
    return this.workspaces
      .filter(({ directory }) => isInside(directory, importer))
      .map(({ packagesByName }) => packagesByName.get(name))
      .find((workspacePackage) => workspacePackage !== undefined);
  }

  // A member can share its name with a published package that the importer asks for by version.
  private isLinked(name: string, importer: string, { manifest }: WorkspacePackage): boolean {
    const range = listAncestors(importer)
      .map((directory) => findDependencyRange(this.manifestsByDirectory.get(directory), name))
      .find((declaredRange) => declaredRange !== undefined);
    return range === undefined || LOCAL_RANGE_PATTERN.test(range) || isCompatible(range, manifest.version);
  }

  private resolveEntry({ directory, manifest }: WorkspacePackage, subpath: string): string | undefined {
    return findPackageEntry(manifest, subpath, (stem) => this.sourcesByStem.get(joinPath(directory, stem)));
  }
}

export function packageNameFromSpecifier(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return scope && name ? `${scope}/${name}` : specifier;
  }

  return specifier.split("/")[0] ?? specifier;
}

function readManifests(files: readonly string[], readFile: ReadFile): ReadonlyMap<string, RepositoryManifest> {
  const directories = [...new Set(files.flatMap(listAncestors))].sort();
  return new Map(directories.flatMap((directory) => {
    const manifest = readManifest(joinPath(directory, "package.json"), readFile);
    return manifest ? [[directory, manifest] as const] : [];
  }));
}

function readManifest(path: string, readFile: ReadFile): RepositoryManifest | undefined {
  const contents = readFile(path);
  const manifest: unknown = contents === undefined ? undefined : ts.parseConfigFileTextToJson(path, contents).config;
  return typeof manifest === "object" && manifest !== null ? manifest : undefined;
}

// Innermost first: a nested workspace has its own packages.
function findWorkspaces(
  manifestsByDirectory: ReadonlyMap<string, RepositoryManifest>,
  readFile: ReadFile,
): readonly Workspace[] {
  return [...manifestsByDirectory]
    .flatMap(([directory, manifest]) => {
      const patterns = listMemberPatterns(manifest, readFile(joinPath(directory, "pnpm-workspace.yaml")));
      return patterns.length > 0
        ? [{ directory, packagesByName: findMembers(directory, patterns, manifestsByDirectory) }]
        : [];
    })
    .sort((left, right) => right.directory.length - left.directory.length);
}

// A name two members share is left out: nothing says which one an import means.
function findMembers(
  workspaceDirectory: string,
  patterns: readonly string[],
  manifestsByDirectory: ReadonlyMap<string, RepositoryManifest>,
): ReadonlyMap<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  const ambiguousNames = new Set<string>();

  for (const [directory, manifest] of manifestsByDirectory) {
    const { name } = manifest;

    if (typeof name !== "string" || !isWorkspaceMember(relative(workspaceDirectory, directory), patterns)) {
      continue;
    }

    if (packages.has(name)) {
      ambiguousNames.add(name);
    }

    packages.set(name, { directory, manifest });
  }

  return new Map([...packages].filter(([name]) => !ambiguousNames.has(name)));
}

function findDependencyRange(manifest: RepositoryManifest | undefined, name: string): string | undefined {
  return [
    manifest?.dependencies,
    manifest?.devDependencies,
    manifest?.optionalDependencies,
    manifest?.peerDependencies,
  ]
    .map((dependencies) => readProperty(dependencies, name))
    .find((range) => typeof range === "string");
}

function readProperty(record: unknown, key: string): unknown {
  return typeof record === "object" && record !== null ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
}

// Only the version parts a caret range fixes: the major version, and the minor version below 1.0.
function isCompatible(range: string, version: unknown): boolean {
  const [, rangeMajor, rangeMinor] = VERSION_PATTERN.exec(range) ?? [];
  const [, major, minor] = VERSION_PATTERN.exec(typeof version === "string" ? version : "") ?? [];
  return major !== undefined && major === rangeMajor && (major !== "0" || rangeMinor === undefined || minor === rangeMinor);
}

/** The directories that contain `file`, innermost first. */
function listAncestors(file: string): readonly string[] {
  const directory = dirname(file);
  return directory === file ? [] : [directory, ...listAncestors(directory)];
}

function isInside(directory: string, file: string): boolean {
  return directory === "." || file.startsWith(`${directory}/`);
}

// TypeScript sources win over JavaScript beside them, as in module resolution.
function indexByStem(files: readonly string[]): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();

  for (const file of files) {
    const stem = file.slice(0, -extname(file).length);
    const known = sources.get(stem);

    if (known === undefined || (isJavaScript(known) && !isJavaScript(file))) {
      sources.set(stem, file);
    }
  }

  return sources;
}

function isJavaScript(file: string): boolean {
  return /\.[cm]?jsx?$/.test(file);
}

function joinPath(directory: string, path: string): string {
  return normalizePath(join(directory, path));
}
