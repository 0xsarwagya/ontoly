import type Parser from "tree-sitter";
import type { SourceSpan } from "@0xsarwagya/ontoly-core";
import type { GoCall } from "./index";

export type SyntaxNode = Parser.SyntaxNode;
type GoCallee = Pick<GoCall, "calleeName" | "receiverName" | "methodName">;

/** Expressions that start with another expression, so a long chain of them is read in a loop. */
export const CHAIN_NODES = new Set([
  "call_expression",
  "selector_expression",
  "index_expression",
  "slice_expression",
  "type_assertion_expression",
  "parenthesized_expression",
  "binary_expression",
]);

export function createSpan(file: string, node: SyntaxNode): SourceSpan {
  return {
    file,
    startLine: node.startPosition.row + 1,
    startColumn: node.startPosition.column,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column,
  };
}

export function describeCall(node: SyntaxNode): GoCallee & Pick<GoCall, "argumentCount"> {
  const argumentCount = listNamed(node.childForFieldName("arguments")).length;
  return { ...describeCallee(node.childForFieldName("function")), argumentCount };
}

function describeCallee(node: SyntaxNode | null): GoCallee {
  let callee = node;
  // An indexed callee is an instantiated generic function: `Func[T]()`.
  while (callee?.type === "index_expression") callee = callee.childForFieldName("operand");
  if (callee?.type === "selector_expression") {
    return {
      calleeName: callee.text,
      receiverName: callee.childForFieldName("operand")?.text,
      methodName: callee.childForFieldName("field")?.text,
    };
  }
  const isNamed = callee?.type === "identifier" || callee?.type === "parenthesized_expression";
  return isNamed ? { calleeName: callee?.text } : {};
}

export function findChainOperand(node: SyntaxNode): SyntaxNode | null | undefined {
  const field = node.childForFieldName("function") ?? node.childForFieldName("operand") ?? node.childForFieldName("left");
  return field ?? listNamed(node)[0];
}

export function listNamed(node: SyntaxNode | null | undefined): readonly SyntaxNode[] {
  return node?.namedChildren.filter((child) => child.type !== "comment") ?? [];
}

// tree-sitter counts the commas between repeated fields as part of the field.
export function listFields(node: SyntaxNode, field: string): readonly SyntaxNode[] {
  return node.childrenForFieldName(field).filter((child) => child.isNamed);
}
