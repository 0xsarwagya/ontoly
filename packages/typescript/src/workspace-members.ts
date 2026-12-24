import { normalizePath } from "@0xsarwagya/ontoly-core";

const GLOB_TOKEN_PATTERN = /\*\*\/|\*\*|\*|\{[^{}]*\}|[^*{]+|\{/g;

export interface WorkspaceManifest {
  readonly workspaces?: unknown;
}

/** The directory globs of a workspace root, from `pnpm-workspace.yaml` or `workspaces`. Empty when it is not one. */
export function listMemberPatterns(manifest: WorkspaceManifest, pnpmWorkspace: string | undefined): readonly string[] {
  const pnpmPatterns = pnpmWorkspace === undefined ? [] : listPnpmPatterns(pnpmWorkspace);

  if (pnpmPatterns.length > 0) {
    return pnpmPatterns;
  }

  const { workspaces } = manifest;
  const patterns: unknown = typeof workspaces === "object" && workspaces !== null && "packages" in workspaces
    ? workspaces.packages
    : workspaces;
  return Array.isArray(patterns) ? patterns.filter((pattern) => typeof pattern === "string") : [];
}

/** Whether the workspace root or a directory below it is a member. `directory` is relative to the root. */
export function isWorkspaceMember(directory: string, patterns: readonly string[]): boolean {
  const path = normalizePath(directory);

  if (path === "" || path === ".") {
    return true;
  }

  const excluded = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  const included = patterns.filter((pattern) => !pattern.startsWith("!"));
  return !path.startsWith("..") && matchesAny(path, included) && !matchesAny(path, excluded);
}

function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/^\.?\//, "").replace(/\/+$/, "").replace(/\/\*\*$/, "/**/*");
  const source = (pattern.match(GLOB_TOKEN_PATTERN) ?? []).map(convertGlobToken).join("");
  return new RegExp(`^${source}$`);
}

function convertGlobToken(token: string): string {
  switch (token) {
    case "**/":
      return "(?:.*/)?";
    case "**":
      return ".*";
    case "*":
      return "[^/]*";
    default:
      return token.startsWith("{") && token.endsWith("}")
        ? `(?:${token.slice(1, -1).split(",").map(escapeRegExp).join("|")})`
        : escapeRegExp(token);
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

// Reads only the `packages` list, as a block or inline, so that no YAML parser is needed.
function listPnpmPatterns(yaml: string): readonly string[] {
  const [, afterKey] = `\n${yaml}`.split(/\r?\npackages[ \t]*:/);

  if (afterKey === undefined) {
    return [];
  }

  const [list = ""] = afterKey.split(/\r?\n(?=[^\s#-])/);
  const inlineList = /^\s*\[([^\]]*)\]/.exec(list)?.[1];
  const items = inlineList === undefined
    ? list.split(/\r?\n/).flatMap((line) => /^\s*-\s+(.*)$/.exec(line)?.[1] ?? [])
    : inlineList.split(/,(?![^{]*\})/);
  return items.map(parseYamlText).filter((item) => item !== "");
}

function parseYamlText(item: string): string {
  const quoted = /^\s*(['"])(.*?)\1/.exec(item)?.[2];
  return quoted ?? item.replace(/(^|\s)#.*$/, "").trim();
}
