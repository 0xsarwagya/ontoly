import { normalizePath } from "@0xsarwagya/ontoly-core";
import { isAbsolute, join } from "node:path";
import ts from "typescript";

const LOCAL_PATH_PATTERN = /^(?:(?:file|link|portal):|workspace:(?=\.))(.*)$/;
const WORKSPACE_PATTERN = /^workspace:(?:(@?[^@]+)@)?(.*)$/;
const ANY_VERSION_PATTERN = /^\*?$/;
const ANY_WORKSPACE_VERSION_PATTERN = /^[*^~]?$/;

/** What a manifest asks for under the name of a dependency. */
export interface DependencySpec {
  readonly spec: string;
  /** The directory of the manifest, which paths are relative to. */
  readonly directory: string;
}

export interface DependencyCandidate {
  readonly name: string;
  readonly version: unknown;
  readonly directory: string;
}

interface VersionRangeParser {
  tryParse(range: string): { test(version: string): boolean } | undefined;
}

/** Whether a dependency certainly means `candidate`. Tags, URLs, aliases and named catalogs do not say. */
export function isSatisfiedBy({ spec, directory }: DependencySpec, candidate: DependencyCandidate): boolean {
  const path = LOCAL_PATH_PATTERN.exec(spec)?.[1];

  if (path !== undefined) {
    return !isAbsolute(path) && normalizePath(join(directory, path, ".")).replace(/\/$/, "") === candidate.directory;
  }

  const workspaceSpec = WORKSPACE_PATTERN.exec(spec);

  if (!workspaceSpec) {
    return ANY_VERSION_PATTERN.test(spec) || isInRange(candidate.version, spec);
  }

  const [, alias = candidate.name, range = ""] = workspaceSpec;
  return alias === candidate.name && (ANY_WORKSPACE_VERSION_PATTERN.test(range) || isInRange(candidate.version, range));
}

function isInRange(version: unknown, declaredRange: string): boolean {
  // TypeScript reads neither `>= 1.0.0` nor `v1.0.0`.
  const range = declaredRange.replace(/([<>=^~])\s+|(?<![\w.-])v(?=\d)/g, "$1");

  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) {
    return false;
  }

  return canDecidePrerelease(version, range) && (getVersionRangeParser()?.tryParse(range)?.test(version) ?? false);
}

// In semver a prerelease is only in a range that names one of the same version, which TypeScript's check ignores.
function canDecidePrerelease(version: string, range: string): boolean {
  const release = /^([\d.]+)-/.exec(version)?.[1];
  return release === undefined || (range.includes(`${release}-`) && !/\s/.test(range.trim()));
}

// TypeScript has a semver range check, but leaves it out of its type declarations.
function getVersionRangeParser(): VersionRangeParser | undefined {
  return (ts as { readonly VersionRange?: VersionRangeParser }).VersionRange;
}
