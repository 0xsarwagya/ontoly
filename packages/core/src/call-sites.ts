import { compareCodeUnits, type JsonObject } from "./index";

export const CALL_SITES_METADATA_KEY = "callSites";

export interface CallSite {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly isResolved: boolean;
}

export type UnresolvedCallSite = {
  readonly line: number;
  readonly callee: string;
};

export type CallSiteSummary = {
  readonly candidates: number;
  readonly resolved: number;
  readonly unresolved: UnresolvedCallSite[];
};

// Frontends record call sites whose callee is in the repository on each file's node; `ontoly coverage` sums them.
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
  const unresolved = sites
    .filter((site) => !site.isResolved)
    .map((site) => ({ line: site.line, callee: site.callee.replace(/\s+/g, "") }))
    .sort((left, right) => left.line - right.line || compareCodeUnits(left.callee, right.callee));

  return {
    candidates: sites.length,
    resolved: sites.length - unresolved.length,
    unresolved,
  };
}
