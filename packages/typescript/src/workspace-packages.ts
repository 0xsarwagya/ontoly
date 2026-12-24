import { dirname, extname, join } from "node:path";
import { normalizePath } from "@0xsarwagya/ontoly-core";
import ts from "typescript";

const DEFAULT_MAIN = "index.js";
const CONVENTIONAL_ENTRIES = ["src/index", "index"] as const;
const OUTPUT_EXTENSION_PATTERN = /(\.d)?\.[cm]?[jt]sx?$/;

interface PackageManifest {
  readonly name?: unknown;
  readonly exports?: unknown;
  readonly source?: unknown;
  readonly types?: unknown;
  readonly typings?: unknown;
  readonly module?: unknown;
  readonly main?: unknown;
}

interface WorkspacePackage {
  readonly name: string;
  readonly directory: string;
  readonly manifest: PackageManifest;
}

/** Finds the source file behind an import of a package that lives in the repository, built or not. */
export class WorkspacePackages {
  private readonly packagesByName: ReadonlyMap<string, WorkspacePackage>;
  private readonly sourcesByStem: ReadonlyMap<string, string>;
  private readonly entriesBySpecifier = new Map<string, string | undefined>();

  constructor(files: Iterable<string>, readFile: (relativePath: string) => string | undefined) {
    const sources = [...files];
    this.packagesByName = findPackages(sources, readFile);
    this.sourcesByStem = indexByStem(sources);
  }

  /** Changes when a manifest that decides an entry point changes. */
  get manifests(): readonly unknown[] {
    return [...this.packagesByName.values()].map(({ directory, manifest }) => [
      directory,
      manifest.name,
      manifest.exports,
      findManifestEntries(manifest),
    ]);
  }

  /** The repository-relative source file `specifier` enters, unless `resolvedFile` shows it is an installed package. */
  findEntry(specifier: string, resolvedFile?: string): string | undefined {
    if (specifier.startsWith(".") || resolvedFile?.includes("/node_modules/")) {
      return undefined;
    }

    if (!this.entriesBySpecifier.has(specifier)) {
      this.entriesBySpecifier.set(specifier, this.resolveEntry(specifier));
    }

    return this.entriesBySpecifier.get(specifier);
  }

  private resolveEntry(specifier: string): string | undefined {
    const name = packageNameFromSpecifier(specifier);
    const workspacePackage = this.packagesByName.get(name);

    if (!workspacePackage) {
      return undefined;
    }

    const subpath = `.${specifier.slice(name.length)}`;
    const stems = findEntryTargets(workspacePackage.manifest, subpath)
      .flatMap((target) => sourceStems(target, subpath === "."));

    if (subpath === "." && stems.length > 0) {
      stems.push(...CONVENTIONAL_ENTRIES);
    }

    return stems
      .map((stem) => this.sourcesByStem.get(joinPath(workspacePackage.directory, stem)))
      .find((file) => file !== undefined);
  }
}

export function packageNameFromSpecifier(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return scope && name ? `${scope}/${name}` : specifier;
  }

  return specifier.split("/")[0] ?? specifier;
}

// A name two manifests share is left out: nothing says which one an import means.
function findPackages(
  files: readonly string[],
  readFile: (relativePath: string) => string | undefined,
): ReadonlyMap<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  const ambiguousNames = new Set<string>();

  for (const directory of listAncestorDirectories(files)) {
    const manifest = readManifest(joinPath(directory, "package.json"), readFile);
    const name = manifest?.name;

    if (!manifest || typeof name !== "string") {
      continue;
    }

    if (packages.has(name)) {
      ambiguousNames.add(name);
    }

    packages.set(name, { name, directory, manifest });
  }

  for (const name of ambiguousNames) {
    packages.delete(name);
  }

  return packages;
}

function listAncestorDirectories(files: readonly string[]): readonly string[] {
  const directories = new Set<string>();

  for (const file of files) {
    let directory = dirname(file);

    while (!directories.has(directory)) {
      directories.add(directory);
      directory = dirname(directory);
    }
  }

  return [...directories].sort();
}

function readManifest(
  path: string,
  readFile: (relativePath: string) => string | undefined,
): PackageManifest | undefined {
  const contents = readFile(path);
  const manifest: unknown = contents === undefined ? undefined : ts.parseConfigFileTextToJson(path, contents).config;
  return typeof manifest === "object" && manifest !== null ? manifest : undefined;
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

function findEntryTargets(manifest: PackageManifest, subpath: string): readonly string[] {
  const source = subpath === "." && typeof manifest.source === "string" ? [manifest.source] : [];

  if (manifest.exports !== undefined && manifest.exports !== null) {
    return [...source, ...findExportTargets(manifest.exports, subpath)];
  }

  return subpath === "." ? findManifestEntries(manifest) : [subpath];
}

function findManifestEntries(manifest: PackageManifest): readonly string[] {
  const entries = [manifest.source, manifest.types, manifest.typings, manifest.module, manifest.main]
    .filter((entry) => typeof entry === "string");
  return entries.length > 0 ? entries : [DEFAULT_MAIN];
}

function findExportTargets(exportsField: unknown, subpath: string): readonly string[] {
  const subpaths = hasSubpaths(exportsField) ? exportsField : { ".": exportsField };

  if (subpath in subpaths) {
    return listTargets(subpaths[subpath]);
  }

  const patterns = Object.keys(subpaths)
    .filter((pattern) => pattern.includes("*"))
    .sort((left, right) => right.indexOf("*") - left.indexOf("*"));

  for (const pattern of patterns) {
    const [prefix = "", suffix = ""] = pattern.split("*");

    if (subpath.length >= pattern.length && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
      return listTargets(subpaths[pattern]).map((target) => target.replaceAll("*", matched));
    }
  }

  return [];
}

function hasSubpaths(exportsField: unknown): exportsField is Readonly<Record<string, unknown>> {
  return typeof exportsField === "object"
    && exportsField !== null
    && Object.keys(exportsField).some((key) => key.startsWith("."));
}

function listTargets(target: unknown): readonly string[] {
  if (typeof target === "string") {
    return [target];
  }

  return typeof target === "object" && target !== null ? Object.values(target).flatMap(listTargets) : [];
}

// `dist/cjs/utils/index.js` is built from `src/utils/index.ts`: drop leading output directories until a source matches.
function sourceStems(target: string, isPackageRoot: boolean): readonly string[] {
  if (extname(target) !== "" && !OUTPUT_EXTENSION_PATTERN.test(target)) {
    return [];
  }

  const segments = normalizePath(target).replace(/^\.\//, "").replace(OUTPUT_EXTENSION_PATTERN, "").split("/");
  const exactStem = segments.join("/");
  const shorterStems = segments
    .map((_, dropped) => segments.slice(dropped).join("/"))
    .filter((stem) => isPackageRoot || stem !== "index");

  return [exactStem, ...shorterStems.flatMap((stem) => [`src/${stem}`, stem])]
    .flatMap((stem) => [stem, `${stem}/index`]);
}

function joinPath(directory: string, path: string): string {
  return normalizePath(join(directory, path));
}
