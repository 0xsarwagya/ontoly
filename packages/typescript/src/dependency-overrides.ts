import { isSatisfiedBy, type DependencyCandidate } from "./dependency-specs";

const LOCAL_SPEC_PATTERN = /^(?:workspace|file|link|portal):/;

/** An entry a workspace root replaces dependencies with, such as `["parent>name@^1", "file:./fork"]`. */
export type DependencyOverride = readonly [selector: string, spec: string];

export interface OverridingManifest {
  readonly pnpm?: unknown;
  readonly overrides?: unknown;
  readonly resolutions?: unknown;
}

export function listOverrides(manifest: OverridingManifest): readonly DependencyOverride[] {
  const { pnpm, overrides, resolutions } = manifest;
  const pnpmOverrides = typeof pnpm === "object" && pnpm !== null && "overrides" in pnpm ? pnpm.overrides : undefined;
  return [pnpmOverrides, overrides, resolutions].flatMap((entries) => flattenOverrides(entries));
}

/** Whether an override gives the name of `candidate` to something else, wherever it applies. */
export function isReplaced(
  candidate: DependencyCandidate,
  overrides: readonly DependencyOverride[],
  rootDirectory: string,
): boolean {
  const selectorPattern = createSelectorPattern(candidate.name);
  return overrides
    .filter(([selector]) => selectorPattern.test(selector))
    .some(([, spec]) => !LOCAL_SPEC_PATTERN.test(spec) || !isSatisfiedBy({ spec, directory: rootDirectory }, candidate));
}

// npm nests the overrides below a package, where `.` is the package itself.
function flattenOverrides(entries: unknown, parent = ""): readonly DependencyOverride[] {
  if (typeof entries !== "object" || entries === null) {
    return [];
  }

  return Object.entries(entries).flatMap(([key, value]): readonly DependencyOverride[] => {
    const selector = key === "." ? parent : key;
    return typeof value === "string" ? [[selector, value]] : flattenOverrides(value, selector);
  });
}

// Matches `name`, `name@range`, `parent>name`, `parent/name` and `**/name`, but not `@scope/name` or `name>child`.
// As in pnpm, a `>` after a space, `|` or `@` belongs to the range.
function createSelectorPattern(name: string): RegExp {
  const escapedName = name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return new RegExp(`(?:^|[/>])(?<!@[^/@>]+/)${escapedName}(?:@(?:[^>]|(?<=[ |@])>)*)?$`);
}
