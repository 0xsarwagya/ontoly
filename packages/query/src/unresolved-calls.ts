import {
  compareCodeUnits,
  findCalledName,
  isTestFile,
  readCallSiteSummary,
  type SoftwareGraph,
  type SoftwareGraphNode,
} from "@0xsarwagya/ontoly-core";

const MAX_REPORTED_SITES = 20;
const LANGUAGE_TEST_FILE_PATTERN = /_test\.(go|py)$|(^|\/)(test_[^/]*|conftest)\.py$|(^|[/.])e2e[/.]/;

// Type aliases, not interfaces, so that they are assignable to JsonObject.
export type UnresolvedCall = {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly isTest: boolean;
};

/** Calls without an edge that may reach a node, keyed by language and called name; source files come before tests. */
export type UnresolvedCallIndex = ReadonlyMap<string, readonly UnresolvedCall[]>;

export type UnresolvedCallReport = {
  readonly name: string;
  readonly total: number;
  /** How many of `total` are in test files. */
  readonly inTests: number;
  /** The first 20, source files before tests. */
  readonly sites: UnresolvedCall[];
  /** Set when the result may be incomplete, or is empty and could be read as proof that nothing calls the node. */
  readonly warning?: string;
};

export function indexUnresolvedCalls(graph: SoftwareGraph): UnresolvedCallIndex {
  const callsByKey = new Map<string, UnresolvedCall[]>();

  for (const node of graph.nodes) {
    const summary = readCallSiteSummary(node.metadata);
    const file = node.file;

    if (!summary || !file) {
      continue;
    }

    const isTest = isTestSource(file, graph.repository.testPaths);

    for (const { line, callee } of [...summary.unresolved, ...summary.possible ?? []]) {
      const name = findCalledName(callee);

      if (name) {
        const key = callKey(node, name);
        const calls = callsByKey.get(key) ?? [];
        calls.push({ file, line, callee, isTest });
        callsByKey.set(key, calls);
      }
    }
  }

  for (const calls of callsByKey.values()) {
    calls.sort(compareSourceBeforeTests);
  }

  return callsByKey;
}

/** Functions and methods are matched by name; other nodes have no call sites of their own, so they match none. */
export function findUnresolvedCallsTo(
  index: UnresolvedCallIndex,
  node: SoftwareGraphNode | undefined,
): readonly UnresolvedCall[] {
  return node && isCallable(node) ? index.get(callKey(node, unqualifiedName(node.name))) ?? [] : [];
}

/** Undefined for a node that is not a function or method. */
export function createUnresolvedCallReport(
  query: {
    readonly callers: (nodeId: string) => readonly SoftwareGraphNode[];
    readonly unresolvedCallsTo: (nodeId: string) => readonly UnresolvedCall[];
  },
  node: SoftwareGraphNode,
): UnresolvedCallReport | undefined {
  if (!isCallable(node)) {
    return undefined;
  }

  const calls = query.unresolvedCallsTo(node.id);
  const name = unqualifiedName(node.name);
  const report = {
    name,
    total: calls.length,
    inTests: calls.filter((call) => call.isTest).length,
    sites: calls.slice(0, MAX_REPORTED_SITES),
  };

  if (report.total > 0) {
    return { ...report, warning: describeUnresolvedCalls(report) };
  }

  return query.callers(node.id).length === 0
    ? { ...report, warning: `No caller of ${name} was found, which does not prove that it is unused; search the source before relying on this.` }
    : report;
}

function describeUnresolvedCalls(report: Omit<UnresolvedCallReport, "warning">): string {
  const calls = report.total === 1 ? "1 unresolved call" : `${report.total} unresolved calls`;
  const tests = report.inTests > 0 ? ` (${report.inTests} in tests)` : "";
  return `${calls} named ${report.name}${tests}; search the source before relying on this.`;
}

function isCallable(node: SoftwareGraphNode): boolean {
  return node.type === "Function" || node.type === "Method";
}

function unqualifiedName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

function callKey(node: SoftwareGraphNode, name: string): string {
  const language = node.metadata?.language;
  return `${language === "javascript" ? "typescript" : String(language)}\0${name}`;
}

// `isTestFile` misses the Go, pytest and e2e file names. Source must sort first here, or the cap could hide it.
function isTestSource(file: string, testPaths: readonly string[] | undefined): boolean {
  return isTestFile(file, testPaths) || LANGUAGE_TEST_FILE_PATTERN.test(file);
}

function compareSourceBeforeTests(left: UnresolvedCall, right: UnresolvedCall): number {
  return (
    Number(left.isTest) - Number(right.isTest) ||
    compareCodeUnits(left.file, right.file) ||
    left.line - right.line ||
    compareCodeUnits(left.callee, right.callee)
  );
}
