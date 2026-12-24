import { compareCodeUnits, isTestFile, type SoftwareGraphNode } from "@0xsarwagya/ontoly-core";
import type { QueryEngine } from "./index";

/** How many candidates an ambiguous name lists. */
export const MAX_NODE_CANDIDATES = 10;

export interface NodeCandidates {
  /** How many nodes matched. */
  readonly total: number;
  /** At most MAX_NODE_CANDIDATES; the most likely first when some are left out. */
  readonly nodes: readonly SoftwareGraphNode[];
}

const NAME_RANK = { exact: 0, differentCase: 1, partial: 2, elsewhere: 3 } as const;

/**
 * The nodes a name most likely means: those it names exactly, then those whose name contains it, then those that
 * match elsewhere, such as in the path. Within each, declarations come before imports and exports, repository
 * source before tests and external nodes, and then the most connected node first. A list that is short enough
 * to show whole keeps its order.
 */
export function listLikelyCandidates(
  query: Pick<QueryEngine, "graph" | "indexes">,
  target: string,
  matches: readonly SoftwareGraphNode[],
): NodeCandidates {
  if (matches.length <= MAX_NODE_CANDIDATES) {
    return { total: matches.length, nodes: matches };
  }

  const { incomingByNodeId, outgoingByNodeId } = query.indexes;
  const testPaths = query.graph.repository.testPaths;
  const ranked = matches.map((node) => ({
    node,
    nameRank: rankName(node, target),
    isRestatement: node.type === "Import" || node.type === "Export",
    isOutsideSource: !node.file || isTestFile(node.file, testPaths),
    degree: (incomingByNodeId.get(node.id)?.length ?? 0) + (outgoingByNodeId.get(node.id)?.length ?? 0),
  }));
  ranked.sort((left, right) =>
    left.nameRank - right.nameRank ||
    Number(left.isRestatement) - Number(right.isRestatement) ||
    Number(left.isOutsideSource) - Number(right.isOutsideSource) ||
    right.degree - left.degree ||
    compareCodeUnits(left.node.id, right.node.id));

  return { total: matches.length, nodes: ranked.slice(0, MAX_NODE_CANDIDATES).map(({ node }) => node) };
}

/** One sentence that names the candidates and says how many were left out. */
export function describeCandidates({ total, nodes }: NodeCandidates): string {
  const ids = nodes.map((node) => node.id).join(", ");
  return total > nodes.length
    ? `The ${nodes.length} most likely of ${total} stable ids: ${ids}`
    : `Use one of these stable ids: ${ids}`;
}

function rankName(node: SoftwareGraphNode, target: string): number {
  const isMember = node.type === "Method" || node.type === "Field";
  const names = isMember ? [node.name, node.name.slice(node.name.lastIndexOf(".") + 1)] : [node.name];
  if (names.includes(target)) {
    return NAME_RANK.exact;
  }
  const lowerCaseTarget = target.toLowerCase();
  if (names.some((name) => name.toLowerCase() === lowerCaseTarget)) {
    return NAME_RANK.differentCase;
  }
  return node.name.toLowerCase().includes(lowerCaseTarget) ? NAME_RANK.partial : NAME_RANK.elsewhere;
}
