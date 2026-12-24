import { isBuiltin } from "node:module";
import { dirname, extname, join, relative } from "node:path";
import { normalizePath } from "@0xsarwagya/ontoly-core";
import ts from "typescript";
import { isReplaced, listOverrides, type OverridingManifest } from "./dependency-overrides";
import { isSatisfiedBy, type DependencyCandidate, type DependencySpec } from "./dependency-specs";
import { findPackageEntry, type PackageManifest } from "./package-entries";
import { isWorkspaceMember, listMemberPatterns, readPnpmMap, type WorkspaceManifest } from "./workspace-members";

const DEFAULT_CATALOG_PATTERN = /^catalog:(?:default)?$/;

interface RepositoryManifest extends PackageManifest, WorkspaceManifest, OverridingManifest {
  readonly dependencies?: unknown;
  readonly devDependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly optionalDependencies?: unknown;
}

interface WorkspacePackage {
  readonly name: string;
  readonly directory: string;
  readonly manifest: RepositoryManifest;
}

interface Workspace {
  readonly directory: string;
  readonly packagesByName: ReadonlyMap<string, WorkspacePackage>;
  /** The versions `catalog:` stands for. */
  readonly catalog: ReadonlyMap<string, string>;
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
    const directories = [...new Set(sources.flatMap(listAncestors))].sort();
    this.manifestsByDirectory = readManifests(directories, readFile);
    this.workspaces = findWorkspaces(directories, this.manifestsByDirectory, readFile);
    this.sourcesByStem = indexByStem(sources);
  }

  /** Changes when a manifest that decides an entry point changes. */
  get manifests(): readonly unknown[] {
    return [
      this.workspaces.map(({ directory, packagesByName, catalog }) => [directory, [...packagesByName.keys()], [...catalog]]),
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

  // A member can share its name with another package that the importer asks for.
  private isLinked(name: string, importer: string, workspacePackage: WorkspacePackage): boolean {
    const dependency = this.findDependency(name, importer);
    return dependency === undefined || isSatisfiedBy(dependency, toCandidate(workspacePackage));
  }

  private findDependency(name: string, importer: string): DependencySpec | undefined {
    for (const directory of listAncestors(importer)) {
      const spec = findDependencySpec(this.manifestsByDirectory.get(directory), name);

      if (spec !== undefined) {
        return { directory, spec: DEFAULT_CATALOG_PATTERN.test(spec) ? this.findCatalogSpec(name, importer) ?? spec : spec };
      }
    }

    return undefined;
  }

  private findCatalogSpec(name: string, importer: string): string | undefined {
    return this.workspaces.find(({ directory }) => isInside(directory, importer))?.catalog.get(name);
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

function readManifests(directories: readonly string[], readFile: ReadFile): ReadonlyMap<string, RepositoryManifest> {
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
  directories: readonly string[],
  manifestsByDirectory: ReadonlyMap<string, RepositoryManifest>,
  readFile: ReadFile,
): readonly Workspace[] {
  return directories
    .flatMap((directory) => {
      const pnpmWorkspace = readFile(joinPath(directory, "pnpm-workspace.yaml")) ?? "";
      const manifest = manifestsByDirectory.get(directory) ?? {};
      const patterns = listMemberPatterns(manifest, pnpmWorkspace);

      if (patterns.length === 0) {
        return [];
      }

      const overrides = [...listOverrides(manifest), ...readPnpmMap(pnpmWorkspace, "overrides")];
      const packages = [...findMembers(directory, patterns, manifestsByDirectory)]
        .filter(([, workspacePackage]) => !isReplaced(toCandidate(workspacePackage), overrides, directory));
      return [{ directory, packagesByName: new Map(packages), catalog: readPnpmMap(pnpmWorkspace, "catalog") }];
    })
    .sort((left, right) => right.directory.length - left.directory.length);
}

function toCandidate({ name, directory, manifest }: WorkspacePackage): DependencyCandidate {
  return { name, directory, version: manifest.version };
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

    packages.set(name, { name, directory, manifest });
  }

  return new Map([...packages].filter(([name]) => !ambiguousNames.has(name)));
}

function findDependencySpec(manifest: RepositoryManifest | undefined, name: string): string | undefined {
  return [
    manifest?.dependencies,
    manifest?.devDependencies,
    manifest?.optionalDependencies,
    manifest?.peerDependencies,
  ]
    .map((dependencies) => readProperty(dependencies, name))
    .find((spec) => typeof spec === "string");
}

function readProperty(record: unknown, key: string): unknown {
  return typeof record === "object" && record !== null ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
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
