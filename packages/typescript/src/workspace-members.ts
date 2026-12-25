import { normalizePath } from "@0xsarwagya/ontoly-core";

const GLOB_TOKEN_PATTERN = /\*\*\/|\*\*|\*|\{[^{}]*\}|[^*{]+|\{/g;
const UNREADABLE_GLOB_PATTERN = /[?[\]]|[@+*!]\(|\{[^}]*\{/;

export interface WorkspaceManifest {
  readonly workspaces?: unknown;
}

/** The directory globs of a workspace root, from `pnpm-workspace.yaml` or `workspaces`. Empty when it is not one. */
export function listMemberPatterns(manifest: WorkspaceManifest, pnpmWorkspace: string): readonly string[] {
  const pnpmPatterns = listPnpmPatterns(pnpmWorkspace);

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
  return !path.startsWith("..")
    && matchesAny(path, included)
    && !matchesAny(path, excluded)
    && !excluded.some((pattern) => UNREADABLE_GLOB_PATTERN.test(pattern));
}

// Package managers look for `<pattern>/package.json`, so `test/**` also matches `test` itself.
function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns
    .map((pattern) => pattern.replace(/^\.?\//, "").replace(/\/+$/, ""))
    .some((pattern) => new RegExp(`^${convertGlob(`${pattern}/package.json`)}$`).test(`${path}/package.json`));
}

function convertGlob(glob: string): string {
  return (glob.match(GLOB_TOKEN_PATTERN) ?? []).map(convertGlobToken).join("");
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
        ? `(?:${token.slice(1, -1).split(",").map(convertGlob).join("|")})`
        : escapeRegExp(token);
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/** A map of text in `pnpm-workspace.yaml`, such as `catalog` or `overrides`, as a block or inline. */
export function readPnpmMap(yaml: string, key: string): ReadonlyMap<string, string> {
  const entries = readYamlSection(yaml, key)
    .split(/\r?\n|[{,}]/)
    .map((line) => /^\s*(['"]?)([^'"#]+?)\1\s*:\s+(.*)$/.exec(line));
  return new Map(entries.flatMap((entry) => entry ? [[entry[2] ?? "", parseYamlText(entry[3] ?? "")] as const] : []));
}

function listPnpmPatterns(yaml: string): readonly string[] {
  const list = readYamlSection(yaml, "packages");
  const inlineList = /^\s*\[([^\]]*)\]/.exec(list)?.[1];
  const items = inlineList === undefined
    ? list.split(/\r?\n/).flatMap((line) => /^\s*-\s+(.*)$/.exec(line)?.[1] ?? [])
    : inlineList.split(/,(?![^{]*\})/);
  return items.map(parseYamlText).filter((item) => item !== "");
}

// What follows a top-level key, up to the next one. Enough for lists and maps of text, without a YAML parser.
function readYamlSection(yaml: string, key: string): string {
  const start = new RegExp(`^(['"]?)${key}\\1[ \\t]*:`, "m").exec(yaml);
  const [section = ""] = start ? yaml.slice(start.index + start[0].length).split(/\r?\n(?=[^\s#-])/) : [];
  // Drops comments, but not a # inside quotes.
  return section.replace(/("[^"\n]*"|'[^'\n]*')|(^|[ \t])#.*$/gm, "$1$2");
}

function parseYamlText(item: string): string {
  const quoted = /^\s*(['"])(.*?)\1/.exec(item)?.[2];
  return quoted ?? item.trim();
}
