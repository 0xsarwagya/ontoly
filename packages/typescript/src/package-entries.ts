import { extname } from "node:path";
import { normalizePath } from "@0xsarwagya/ontoly-core";

const DEFAULT_MAIN = "index.js";
const SOURCE_CONDITION = "source";
const CODE_EXTENSION_PATTERN = /(\.d)?\.[cm]?[jt]sx?$/;
const DECLARATION_PATTERN = /\.d\.[cm]?ts$/;
const OUTPUT_DIRECTORIES: ReadonlySet<string> = new Set(["dist", "build", "lib", "out", "output"]);
const FORMAT_DIRECTORIES: ReadonlySet<string> = new Set([
  "cjs", "commonjs", "es", "es6", "esm", "main", "module", "types", "typings", "umd",
]);

export interface PackageManifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly exports?: unknown;
  readonly source?: unknown;
  readonly types?: unknown;
  readonly typings?: unknown;
  readonly module?: unknown;
  readonly main?: unknown;
}

interface EntryTarget {
  readonly path: string;
  /** The manifest names it as the source instead of the built file. */
  readonly isSource: boolean;
}

/** Finds the source file with a path in the package, without its extension. */
type FindSource = (stem: string) => string | undefined;

/** The one source file `subpath` of a package enters. None when its conditions enter different files. */
export function findPackageEntry(
  manifest: PackageManifest,
  subpath: string,
  findSource: FindSource,
): string | undefined {
  const targets = listEntryTargets(manifest, subpath).filter(({ path }) => isCode(path));
  const declaredSources = targets
    .filter((target) => target.isSource)
    .map((target) => findExactSources(target.path, findSource))
    .filter((sources) => sources.length > 0);

  if (declaredSources.length > 0) {
    return findSharedSource(declaredSources);
  }

  const sources = targets
    .filter((target) => !target.isSource)
    .map(({ path }) => ({ path, files: findTargetSources(path, subpath, findSource) }))
    // A bundled declaration file often has no source of its own.
    .filter(({ path, files }) => files.length > 0 || !DECLARATION_PATTERN.test(path));
  return findSharedSource(sources.map(({ files }) => files));
}

/** The manifest fields that name the package root. */
export function listManifestEntries(manifest: PackageManifest): readonly string[] {
  const entries = [manifest.types, manifest.typings, manifest.module, manifest.main]
    .filter((entry) => typeof entry === "string");
  return entries.length > 0 ? entries : [DEFAULT_MAIN];
}

function findSharedSource(sourcesByTarget: readonly (readonly string[])[]): string | undefined {
  const [first = [], ...others] = sourcesByTarget;
  const shared = first.filter((file) => others.every((sources) => sources.includes(file)));
  return shared.length === 1 ? shared[0] : undefined;
}

function listEntryTargets(manifest: PackageManifest, subpath: string): readonly EntryTarget[] {
  const isPackageRoot = subpath === ".";
  const source = isPackageRoot && typeof manifest.source === "string"
    ? [{ path: manifest.source, isSource: true }]
    : [];

  if (manifest.exports !== undefined && manifest.exports !== null) {
    return [...source, ...findExportTargets(manifest.exports, subpath)];
  }

  const built = isPackageRoot ? listManifestEntries(manifest) : [subpath];
  return [...source, ...built.map((path) => ({ path, isSource: false }))];
}

function findExportTargets(exportsField: unknown, subpath: string): readonly EntryTarget[] {
  const subpaths = hasSubpaths(exportsField) ? exportsField : { ".": exportsField };

  if (Object.hasOwn(subpaths, subpath)) {
    return listTargets(subpaths[subpath]);
  }

  const patterns = Object.keys(subpaths).filter((pattern) => pattern.includes("*")).sort(comparePatterns);

  for (const pattern of patterns) {
    const [prefix = "", suffix = ""] = pattern.split("*");

    if (subpath.length >= pattern.length && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
      return listTargets(subpaths[pattern])
        .map((target) => ({ ...target, path: target.path.replaceAll("*", matched) }));
    }
  }

  return [];
}

// Node's order: the longest text before the `*` wins, then the longest pattern.
function comparePatterns(left: string, right: string): number {
  return right.indexOf("*") - left.indexOf("*") || right.length - left.length;
}

function hasSubpaths(exportsField: unknown): exportsField is Readonly<Record<string, unknown>> {
  return typeof exportsField === "object"
    && exportsField !== null
    && Object.keys(exportsField).some((key) => key.startsWith("."));
}

function listTargets(target: unknown, isSource = false): readonly EntryTarget[] {
  if (typeof target === "string") {
    return [{ path: target, isSource }];
  }

  return typeof target === "object" && target !== null
    ? Object.entries(target).flatMap(([condition, nested]) =>
      listTargets(nested, isSource || condition === SOURCE_CONDITION))
    : [];
}

function isCode(path: string): boolean {
  return extname(path) === "" || CODE_EXTENSION_PATTERN.test(path);
}

// Built files keep their path below the output directory, so only output directories are dropped from it.
function findTargetSources(target: string, subpath: string, findSource: FindSource): readonly string[] {
  const exactSources = findExactSources(target, findSource);

  if (exactSources.length > 0) {
    return exactSources;
  }

  const segments = splitPath(target);
  const sources = listOutputDepths(segments, subpath)
    .map((depth) => segments.slice(depth).join("/"))
    .flatMap((path) => findFirstSource([`src/${path}`, path], hasExtension(target), findSource));
  return [...new Set(sources)];
}

function findExactSources(target: string, findSource: FindSource): readonly string[] {
  return findFirstSource([splitPath(target).join("/")], hasExtension(target), findSource);
}

function findFirstSource(paths: readonly string[], isFile: boolean, findSource: FindSource): readonly string[] {
  const source = paths
    .flatMap((path) => isFile ? [path] : [path, `${path}/index`])
    .map((path) => findSource(path))
    .find((file) => file !== undefined);
  return source === undefined ? [] : [source];
}

/** How many leading directories of a built file can be build output: `dist/cjs/a.js` is 1 or 2 deep. */
function listOutputDepths(segments: readonly string[], subpath: string): readonly number[] {
  const packageDirectories = listPackageDirectories(segments, subpath);
  const directories = segments.slice(0, -1);
  const firstSourceDirectory = directories.findIndex((directory, index) => {
    const isOutput = index === 0 && OUTPUT_DIRECTORIES.has(directory);
    const isFormat = FORMAT_DIRECTORIES.has(directory) && !packageDirectories.includes(directory);
    return !isOutput && !isFormat;
  });
  const maxDepth = firstSourceDirectory === -1 ? directories.length : firstSourceDirectory;
  return Array.from({ length: maxDepth }, (_, index) => index + 1);
}

// A format directory the import names, such as `ui/types`, is part of the package, unless it imports the build output.
function listPackageDirectories(target: readonly string[], subpath: string): readonly string[] {
  const subpathSegments = splitPath(subpath);
  const [outputDirectory = ""] = subpathSegments;
  const isBuildOutput = OUTPUT_DIRECTORIES.has(outputDirectory) && subpathSegments.join("/") === target.join("/");
  return isBuildOutput ? [] : subpathSegments;
}

function splitPath(path: string): readonly string[] {
  return normalizePath(path).replace(/^\.\//, "").replace(CODE_EXTENSION_PATTERN, "").split("/");
}

function hasExtension(path: string): boolean {
  return CODE_EXTENSION_PATTERN.test(path);
}
