import { posix } from "node:path";

/** A path as far as the source tells it. */
export interface GoPathText {
  readonly text: string;
  /** What comes before `text` and is only known at run time, with expressions in braces: `{config.RootPath}/v1`. */
  readonly unresolvedPrefix?: string | undefined;
  /** What comes after `text`, from the first part that is only known at run time: `{id}/files`. */
  readonly unresolvedSuffix?: string | undefined;
}

export type PathJoiner = (prefix: string, path: string) => string;

export interface GoRouterFramework {
  readonly name: "gin" | "echo" | "fiber" | "chi";
  readonly importPath: string;
  readonly routerTypes: ReadonlySet<string>;
  /** Types that always serve from the root, so nothing can prefix them. */
  readonly rootTypes: ReadonlySet<string>;
  readonly routeMethods: ReadonlySet<string>;
  /** Position of the handler among a route's arguments, counted from the end when negative. */
  readonly handlerPosition: number;
  readonly joinPath: PathJoiner;
}

const UPPERCASE_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]);
const CAPITALIZED_METHODS = new Set(["Get", "Post", "Put", "Delete", "Patch"]);

export const GIN_ROUTER: GoRouterFramework = {
  name: "gin",
  importPath: "github.com/gin-gonic/gin",
  routerTypes: new Set(["Engine", "RouterGroup", "IRouter", "IRoutes"]),
  rootTypes: new Set(["Engine"]),
  routeMethods: UPPERCASE_METHODS,
  handlerPosition: -1,
  joinPath: (prefix, path) => (path === "" && prefix !== "" ? prefix : posix.join("/", prefix, path)),
};

export const ECHO_ROUTER: GoRouterFramework = {
  name: "echo",
  importPath: "github.com/labstack/echo",
  routerTypes: new Set(["Echo", "Group"]),
  rootTypes: new Set(["Echo"]),
  routeMethods: UPPERCASE_METHODS,
  handlerPosition: 1,
  joinPath: (prefix, path) => withLeadingSlash(`${prefix}${path}`),
};

export const FIBER_ROUTER: GoRouterFramework = {
  name: "fiber",
  importPath: "github.com/gofiber/fiber",
  routerTypes: new Set(["App", "Group", "Router"]),
  rootTypes: new Set(),
  routeMethods: CAPITALIZED_METHODS,
  handlerPosition: -1,
  joinPath: joinIgnoringTrailingSlash,
};

export const CHI_ROUTER: GoRouterFramework = {
  name: "chi",
  importPath: "github.com/go-chi/chi",
  routerTypes: new Set(["Mux", "Router"]),
  rootTypes: new Set(),
  routeMethods: CAPITALIZED_METHODS,
  handlerPosition: -1,
  joinPath: joinIgnoringTrailingSlash,
};

const FRAMEWORKS = [GIN_ROUTER, ECHO_ROUTER, FIBER_ROUTER, CHI_ROUTER];

export function findRouterFramework(importPath: string): GoRouterFramework | undefined {
  return FRAMEWORKS.find((framework) => importPath.replace(/\/v\d+$/, "") === framework.importPath);
}

export function isKnownPath(path: GoPathText): boolean {
  return path.unresolvedPrefix === undefined && path.unresolvedSuffix === undefined;
}

export function combinePaths(left: GoPathText, right: GoPathText, joinPath: PathJoiner): GoPathText {
  if (left.unresolvedSuffix !== undefined) return extendSuffix(left, left.unresolvedSuffix, right, joinPath);
  if (right.unresolvedPrefix !== undefined) {
    return left.text === ""
      ? { ...right, unresolvedPrefix: `${left.unresolvedPrefix ?? ""}${right.unresolvedPrefix}` }
      : { ...left, unresolvedSuffix: writePath(right) };
  }
  // An unknown group serves an empty path at its own.
  if (left.unresolvedPrefix !== undefined && left.text === "" && right.text === "") return left;
  return keepWholeSegments({ ...right, text: joinPath(left.text, right.text), unresolvedPrefix: left.unresolvedPrefix });
}

function extendSuffix(left: GoPathText, suffix: string, right: GoPathText, joinPath: PathJoiner): GoPathText {
  const joined = joinPath(`${left.text}${suffix}`, writePath(right));
  const suffixStart = joined.indexOf(suffix);
  return suffixStart === -1
    ? { ...left, unresolvedSuffix: `${suffix}${writePath(right)}` }
    : { ...left, text: joined.slice(0, suffixStart), unresolvedSuffix: joined.slice(suffixStart) };
}

/** The path of a route: the known text that ends it, unless its group's prefix is known and its own end is not. */
export function joinRoutePath(prefix: GoPathText, path: GoPathText, joinPath: PathJoiner): GoPathText {
  const isEndKnown = prefix.unresolvedSuffix === undefined && path.unresolvedPrefix === undefined;
  if (isEndKnown || path.text === "" && isKnownPath(path)) return combinePaths(prefix, path, joinPath);
  const text = path.text === "" ? "" : joinPath("", path.text);
  return { ...path, text, unresolvedPrefix: `${writePath(prefix)}${path.unresolvedPrefix ?? ""}` };
}

/** Whether the source tells nothing of a route's whole path. The `/` of an unknown group is known to be its root. */
export function isUnknownRoute(wholePath: GoPathText, path: GoPathText): boolean {
  const isGroupRoot = isKnownPath(path) && path.text === "/";
  return !isKnownPath(wholePath) && ["", "/"].includes(wholePath.text) && !isGroupRoot;
}

/** The whole path, with the parts that are only known at run time in braces. */
export function writePath({ unresolvedPrefix = "", text, unresolvedSuffix = "" }: GoPathText): string {
  return `${unresolvedPrefix}${text}${unresolvedSuffix}`;
}

// After `{name}`, the text up to the next slash belongs to a segment that is not known.
function keepWholeSegments(path: GoPathText): GoPathText {
  if (path.unresolvedPrefix === undefined || path.text === "" || path.text.startsWith("/")) return path;
  const firstSlash = path.text.indexOf("/");
  const segmentEnd = firstSlash === -1 ? path.text.length : firstSlash;
  return {
    ...path,
    text: path.text.slice(segmentEnd),
    unresolvedPrefix: `${path.unresolvedPrefix}${path.text.slice(0, segmentEnd)}`,
  };
}

// Both frameworks serve `/` of a group at the group's own path.
function joinIgnoringTrailingSlash(prefix: string, path: string): string {
  const parent = prefix.replace(/\/+$/, "");
  if (parent !== "" && (path === "" || path === "/")) return withLeadingSlash(parent);
  return `${withLeadingSlash(parent, "")}${withLeadingSlash(path)}`;
}

function withLeadingSlash(path: string, whenEmpty = "/"): string {
  if (path === "") return whenEmpty;
  return path.startsWith("/") ? path : `/${path}`;
}
