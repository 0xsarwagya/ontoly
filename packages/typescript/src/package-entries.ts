import { extname } from "node:path";
import { normalizePath } from "@0xsarwagya/ontoly-core";

const DEFAULT_MAIN = "index.js";
const SOURCE_CONDITION = "source";
const CODE_EXTENSION_PATTERN = /(\.d)?\.[cm]?[jt]sx?$/;
const DECLARATION_PATTERN = /\.d\.[cm]?ts$/;
/** `dist`, or one directory per format: `dist-cjs`. */
const OUTPUT_DIRECTORY_PATTERN = /^(?:dist|build|lib|out|output)(?:-(?:cjs|commonjs|es|es6|esm|types|umd))?$/;
/** Bundlers add it to the name of the source: `index.esm.js`. */
const BUNDLE_FORMAT_PATTERN = /(?:\.(?:cjs|esm|umd|min))+$/;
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

/** What a condition or manifest field leads to: a file, or more conditions. */
type EntryTarget = string | readonly EntryBranch[];

interface EntryBranch {
  readonly condition: string;
  readonly target: EntryTarget;
}

/** Finds the source file with a path in the package, without its extension. */
type FindSource = (stem: string) => string | undefined;

/** The one source file `subpath` of a package enters. None when its conditions enter different files. */
export function findPackageEntry(
  manifest: PackageManifest,
  subpath: string,
  findSource: FindSource,
): string | undefined {
  return findSharedSource(listTargetSources(findEntryTarget(manifest, subpath), subpath, findSource));
}

/** The possible sources of each file `target` leads to. A `source` condition stands for the conditions beside it only. */
function listTargetSources(target: EntryTarget, subpath: string, findSource: FindSource): readonly (readonly string[])[] {
  if (typeof target === "string") {
    const sources = isCode(target) ? findTargetSources(target, subpath, findSource) : [];
    return !isCode(target) || isBundledDeclaration(target, sources) ? [] : [sources];
  }

  const declaredSources = target
    .filter(({ condition }) => condition === SOURCE_CONDITION)
    .flatMap((branch) => listTargetPaths(branch.target))
    .filter(isCode)
    .map((path) => ({ path, sources: findExactSources(path, findSource) }))
    .filter(({ path, sources }) => !isBundledDeclaration(path, sources))
    .map(({ sources }) => sources);
  return declaredSources.some((sources) => sources.length > 0)
    ? declaredSources
    : target
      .filter(({ condition }) => condition !== SOURCE_CONDITION)
      .flatMap((branch) => listTargetSources(branch.target, subpath, findSource));
}

/** A bundled declaration file often has no source of its own, which says nothing about the entry. */
function isBundledDeclaration(path: string, sources: readonly string[]): boolean {
  return sources.length === 0 && DECLARATION_PATTERN.test(path);
}

function listTargetPaths(target: EntryTarget): readonly string[] {
  return typeof target === "string" ? [target] : target.flatMap((branch) => listTargetPaths(branch.target));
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

function findEntryTarget(manifest: PackageManifest, subpath: string): EntryTarget {
  const isPackageRoot = subpath === ".";
  const source = isPackageRoot && typeof manifest.source === "string"
    ? [{ condition: SOURCE_CONDITION, target: manifest.source }]
    : [];

  if (manifest.exports !== undefined && manifest.exports !== null) {
    return [...source, { condition: "exports", target: findExportTarget(manifest.exports, subpath) }];
  }

  const built = isPackageRoot ? listManifestEntries(manifest) : [subpath];
  return [...source, ...built.map((target) => ({ condition: "default", target }))];
}

function findExportTarget(exportsField: unknown, subpath: string): EntryTarget {
  const subpaths = hasSubpaths(exportsField) ? exportsField : { ".": exportsField };

  if (Object.hasOwn(subpaths, subpath)) {
    return readTarget(subpaths[subpath]);
  }

  const patterns = Object.keys(subpaths).filter((pattern) => pattern.includes("*")).sort(comparePatterns);

  for (const pattern of patterns) {
    const [prefix = "", suffix = ""] = pattern.split("*");

    if (subpath.length >= pattern.length && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      return readTarget(subpaths[pattern], subpath.slice(prefix.length, subpath.length - suffix.length));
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

function readTarget(target: unknown, matched = "*"): EntryTarget {
  if (typeof target === "string") {
    return target.replaceAll("*", () => matched);
  }

  return typeof target === "object" && target !== null
    ? Object.entries(target).map(([condition, nested]) => ({ condition, target: readTarget(nested, matched) }))
    : [];
}

function isCode(path: string): boolean {
  return extname(path) === "" || CODE_EXTENSION_PATTERN.test(path);
}

// Built files keep their path below the output directory, so only output directories are dropped from it.
function findTargetSources(target: string, subpath: string, findSource: FindSource): readonly string[] {
  const exactSources = findExactSources(target, findSource);
  const findSourcesOf = (paths: readonly string[]): readonly string[] =>
    [...new Set(paths.flatMap((path) => findFirstSource([`src/${path}`, path], hasExtension(target), findSource)))];

  if (exactSources.length > 0) {
    return exactSources;
  }

  const segments = splitPath(target);
  const paths = listOutputDepths(segments, subpath).map((depth) => segments.slice(depth).join("/"));
  const sources = findSourcesOf(paths);
  return sources.length > 0 ? sources : findSourcesOf(paths.map((path) => path.replace(BUNDLE_FORMAT_PATTERN, "")));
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
    const isOutput = index === 0 && OUTPUT_DIRECTORY_PATTERN.test(directory);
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
  const isBuildOutput = OUTPUT_DIRECTORY_PATTERN.test(outputDirectory) && subpathSegments.join("/") === target.join("/");
  return isBuildOutput ? [] : subpathSegments;
}

function splitPath(path: string): readonly string[] {
  return normalizePath(path).replace(/^\.\//, "").replace(CODE_EXTENSION_PATTERN, "").split("/");
}

function hasExtension(path: string): boolean {
  return CODE_EXTENSION_PATTERN.test(path);
}
