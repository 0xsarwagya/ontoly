import { compareCodeUnits, type JsonObject } from "./index";

export const CALL_SITES_METADATA_KEY = "callSites";
/** Lines of a file that register a route whose path is only known at run time. */
export const UNRESOLVED_ROUTES_METADATA_KEY = "unresolvedRoutes";

const MAX_POSSIBLE_CALLEE_LENGTH = 80;
const MAX_CALLED_NAME_LENGTH = 200;
const NAME_CHARACTER_PATTERN = /[\p{ID_Continue}$#]/u;
const CLOSED_LITERAL_PATTERN = /["'`]\]$/;

// `unresolved` calls repository code without an edge; `possible` has an unknown target whose name the repository declares.
export type CallResolution = "resolved" | "unresolved" | "possible";

export interface CallSite {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly resolution: CallResolution;
}

export type UnresolvedCallSite = {
  readonly line: number;
  readonly callee: string;
};

export type CallSiteSummary = {
  readonly candidates: number;
  readonly resolved: number;
  readonly unresolved: UnresolvedCallSite[];
  readonly possible?: UnresolvedCallSite[];
};

/** The function or method name a callee expression ends in, such as `send` in `this.mailer.send` or `mailer["send"]`. */
export function findCalledName(callee: string): string | undefined {
  const characters = [...callee.slice(-MAX_CALLED_NAME_LENGTH)];
  let end = characters.length;

  while (characters[end - 1] === "!") {
    end -= 1;
  }

  if (CLOSED_LITERAL_PATTERN.test(characters.slice(0, end).slice(-2).join(""))) {
    end -= 2;
  }

  let start = end;

  while (NAME_CHARACTER_PATTERN.test(characters[start - 1] ?? "")) {
    start -= 1;
  }

  return characters.slice(start, end).join("") || undefined;
}

export function readCallSiteSummary(metadata: JsonObject | undefined): CallSiteSummary | undefined {
  const summary = metadata?.[CALL_SITES_METADATA_KEY] as Partial<CallSiteSummary> | undefined;
  const isSummary = typeof summary?.candidates === "number"
    && typeof summary.resolved === "number"
    && Array.isArray(summary.unresolved);
  return isSummary ? summary as CallSiteSummary : undefined;
}

// Frontends record call sites on each file's node. `ontoly coverage` sums them, leaving `possible` ones out.
export function addCallSiteSummaries<T extends { readonly metadata?: JsonObject | undefined }>(
  symbolsById: Map<string, T>,
  fileSymbolIds: ReadonlyMap<string, string>,
  sites: readonly CallSite[],
): void {
  for (const [file, fileSites] of groupByFile(sites)) {
    const symbolId = fileSymbolIds.get(file);
    const symbol = symbolId === undefined ? undefined : symbolsById.get(symbolId);

    if (symbolId !== undefined && symbol) {
      const metadata = { ...symbol.metadata, [CALL_SITES_METADATA_KEY]: summarizeCallSites(fileSites) };
      symbolsById.set(symbolId, { ...symbol, metadata });
    }
  }
}

function groupByFile(sites: readonly CallSite[]): ReadonlyMap<string, readonly CallSite[]> {
  const sitesByFile = new Map<string, CallSite[]>();

  for (const site of sites) {
    const fileSites = sitesByFile.get(site.file) ?? [];
    fileSites.push(site);
    sitesByFile.set(site.file, fileSites);
  }

  return sitesByFile;
}

function summarizeCallSites(sites: readonly CallSite[]): CallSiteSummary {
  const unresolved = listCallSites(sites, "unresolved");
  const resolvedCount = sites.filter((site) => site.resolution === "resolved").length;
  const possible = listCallSites(sites, "possible")
    .map((site) => ({ ...site, callee: shortenCallee(site.callee) }));

  return {
    candidates: resolvedCount + unresolved.length,
    resolved: resolvedCount,
    unresolved,
    ...(possible.length > 0 ? { possible } : {}),
  };
}

function listCallSites(sites: readonly CallSite[], resolution: CallResolution): UnresolvedCallSite[] {
  return sites
    .filter((site) => site.resolution === resolution)
    .map((site) => ({ line: site.line, callee: site.callee.replace(/\s+/g, "") }))
    .sort((left, right) => left.line - right.line || compareCodeUnits(left.callee, right.callee));
}

// Keeps the end, which holds the called name.
function shortenCallee(callee: string): string {
  return callee.length > MAX_POSSIBLE_CALLEE_LENGTH ? `…${callee.slice(1 - MAX_POSSIBLE_CALLEE_LENGTH)}` : callee;
}
