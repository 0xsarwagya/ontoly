import type Parser from "tree-sitter";
import type { PythonParameter } from "./index";

type SyntaxNode = Parser.SyntaxNode;

export const CALL_STEP = "()";
export const AWAIT_STEP = "await";
export const SUBSCRIPT_STEP = "[]";
export const NONE_ROOT = "None";

/** A name and what is applied to it: `(await self.api.load()).name` is `self` with `api`, `load`, `()`, `await`, `name`. */
export interface PythonReference {
  readonly root: string;
  readonly path: readonly string[];
}

/** Literal text and references joined in order: `f"{base}/tags"` is a reference to `base` and `"/tags"`. */
export type PythonExpression = readonly (string | PythonReference)[];

/** Where names bind: a module (its script id) or one function body. */
export interface PythonScope {
  readonly id: string;
  readonly ownerId: string;
  readonly file: string;
  readonly parentId?: string | undefined;
}

/** One way a scope binds a name; annotation and value are both unset when the bound value is unknown. */
export interface PythonBinding {
  readonly scopeId: string;
  readonly name: string;
  readonly annotation?: string | undefined;
  readonly value?: PythonExpression | undefined;
  // The arguments of the outermost call, when the value is one.
  readonly callArguments?: readonly PythonCallArgument[] | undefined;
}

export interface PythonCallArgument {
  readonly keyword?: string | undefined;
  readonly value?: PythonExpression | undefined;
  readonly isUnpacked: boolean;
}

export interface ScopeContext {
  readonly file: string;
  readonly moduleId: string;
  readonly scopes: PythonScope[];
  readonly bindings: PythonBinding[];
  readonly globalNames: Set<string>;
}

const IMPLICIT_RECEIVERS = new Set(["self", "cls"]);

export function functionScopeId(file: string, functionNode: SyntaxNode): string {
  return `${file}#${functionNode.startPosition.row + 1}:${functionNode.startPosition.column}`;
}

export function openFunctionScope(
  ctx: ScopeContext,
  scope: PythonScope,
  parameters: readonly PythonParameter[],
  hasReceiver: boolean,
): void {
  ctx.scopes.push(scope);
  parameters.forEach((parameter, index) => {
    if (index === 0 && hasReceiver && IMPLICIT_RECEIVERS.has(parameter.name)) return;
    const annotation = parameter.kind === "positional" ? parameter.annotation : undefined;
    ctx.bindings.push({ scopeId: scope.id, name: parameter.name, annotation });
  });
}

/** Records the names `node` itself binds in `scope`; children are left to the caller's walk. */
export function recordBindings(ctx: ScopeContext, node: SyntaxNode, scope: PythonScope): void {
  switch (node.type) {
    case "assignment":
      recordAssignment(ctx, node, scope);
      break;
    case "named_expression":
      bindName(ctx, scope, node.childForFieldName("name"), node.childForFieldName("value"));
      break;
    case "augmented_assignment":
    case "for_statement":
    case "for_in_clause":
      bindUnknownNames(ctx, scope, node.childForFieldName("left"));
      break;
    case "as_pattern_target":
    case "case_pattern":
    case "nonlocal_statement":
      bindUnknownNames(ctx, scope, node);
      break;
    case "global_statement":
      recordGlobals(ctx, node, scope);
      break;
    case "function_definition":
    case "class_definition":
      if (scope.id !== ctx.moduleId) bindUnknownNames(ctx, scope, node.childForFieldName("name"));
      break;
  }
}

/** Records the names bound at module level, including those in `if`, `try`, `with` and loop blocks. */
export function recordModuleBindings(ctx: ScopeContext, node: SyntaxNode, scope: PythonScope): void {
  recordBindings(ctx, node, scope);
  if (node.type === "function_definition" || node.type === "class_definition") return;
  for (const child of node.namedChildren) {
    recordModuleBindings(ctx, child, scope);
  }
}

/** A name declared `global` in a function is the module's name there, not a local one. */
export function dropGlobalNames(ctx: ScopeContext): readonly PythonBinding[] {
  return ctx.bindings.filter((binding) => !ctx.globalNames.has(scopedName(binding.scopeId, binding.name)));
}

function recordGlobals(ctx: ScopeContext, node: SyntaxNode, scope: PythonScope): void {
  for (const { text: name } of node.namedChildren) {
    ctx.globalNames.add(scopedName(scope.id, name));
    ctx.bindings.push({ scopeId: ctx.moduleId, name });
  }
}

function scopedName(scopeId: string, name: string): string {
  return `${scopeId}\0${name}`;
}

function recordAssignment(ctx: ScopeContext, node: SyntaxNode, scope: PythonScope): void {
  const target = node.childForFieldName("left");
  const annotation = node.childForFieldName("type")?.text;
  if (target?.type === "identifier") {
    bindName(ctx, scope, target, assignedValue(node), annotation);
  } else if (target && target.type !== "attribute" && target.type !== "subscript") {
    bindUnknownNames(ctx, scope, target);
  }
}

/** The value of an assignment, also through a chain such as `first = second = value`. */
export function assignedValue(assignment: SyntaxNode): SyntaxNode | null {
  const value = assignment.childForFieldName("right");
  return value?.type === "assignment" ? assignedValue(value) : value;
}

function bindName(
  ctx: ScopeContext,
  scope: PythonScope,
  target: SyntaxNode | null,
  value: SyntaxNode | null,
  annotation?: string,
): void {
  if (!target) return;
  ctx.bindings.push({
    scopeId: scope.id,
    name: target.text,
    annotation,
    value: value ? readExpression(value) : undefined,
    callArguments: value?.type === "call" ? readArguments(value) : undefined,
  });
}

function bindUnknownNames(ctx: ScopeContext, scope: PythonScope, target: SyntaxNode | null): void {
  if (!target || target.type === "attribute" || target.type === "subscript") return;
  if (target.type === "identifier") ctx.bindings.push({ scopeId: scope.id, name: target.text });
  for (const child of target.namedChildren) {
    bindUnknownNames(ctx, scope, child);
  }
}

export function readArguments(call: SyntaxNode): readonly PythonCallArgument[] {
  const argumentList = call.childForFieldName("arguments");
  if (argumentList?.type !== "argument_list") return [];
  return argumentList.namedChildren
    .filter((argument) => argument.type !== "comment")
    .map((argument) => {
      const isKeyword = argument.type === "keyword_argument";
      const valueNode = isKeyword ? argument.childForFieldName("value") : argument;
      return {
        keyword: isKeyword ? argument.childForFieldName("name")?.text : undefined,
        value: valueNode ? readExpression(valueNode) : undefined,
        isUnpacked: argument.type === "list_splat" || argument.type === "dictionary_splat",
      };
    });
}

/** Undefined when the expression is anything but text, a reference, or a concatenation of both. */
export function readExpression(node: SyntaxNode): PythonExpression | undefined {
  switch (node.type) {
    case "string":
      return readString(node);
    case "concatenated_string":
      return joinExpressions(node.namedChildren);
    case "binary_operator": {
      const operands = [node.childForFieldName("left"), node.childForFieldName("right")];
      const isConcatenation = node.childForFieldName("operator")?.text === "+";
      return isConcatenation ? joinExpressions(operands.filter((operand) => operand !== null)) : undefined;
    }
    case "parenthesized_expression":
      return readOnlyChild(node, readExpression);
    default: {
      const reference = readReference(node);
      return reference && [reference];
    }
  }
}

function readOnlyChild<Result>(
  { namedChildren: [child, ...others] }: SyntaxNode,
  read: (node: SyntaxNode) => Result | undefined,
): Result | undefined {
  return child && others.length === 0 ? read(child) : undefined;
}

function joinExpressions(nodes: readonly SyntaxNode[]): PythonExpression | undefined {
  const expressions = nodes.map(readExpression);
  return expressions.every((expression) => expression !== undefined) ? expressions.flat() : undefined;
}

function readString(node: SyntaxNode): PythonExpression | undefined {
  const isBytes = /^[a-z]*b/i.test(node.namedChildren.find((child) => child.type === "string_start")?.text ?? "");
  const parts = node.namedChildren
    .filter((child) => child.type !== "string_start" && child.type !== "string_end")
    .map(readStringPart);
  if (isBytes || !parts.every((part) => part !== undefined)) return undefined;
  return parts.length > 0 ? parts : [""];
}

function readStringPart(part: SyntaxNode): string | PythonReference | undefined {
  if (part.type === "string_content") return readStringContent(part);
  return readOnlyChild(part, readReference);
}

function readStringContent(content: SyntaxNode): string | undefined {
  if (content.namedChildren.some((child) => child.type === "escape_sequence")) return undefined;
  const hasEscapedBraces = content.namedChildren.some((child) => child.type === "escape_interpolation");
  return hasEscapedBraces ? content.text.replaceAll("{{", "{").replaceAll("}}", "}") : content.text;
}

/** Undefined for anything that is not a chain of attributes, calls, subscripts and awaits on one name. */
export function readReference(node: SyntaxNode): PythonReference | undefined {
  switch (node.type) {
    case "identifier":
      return { root: node.text, path: [] };
    case "none":
      return { root: NONE_ROOT, path: [] };
    case "parenthesized_expression":
      return readOnlyChild(node, readReference);
    case "attribute":
      return extendReference(node.childForFieldName("object"), node.childForFieldName("attribute")?.text ?? "");
    case "call":
      return extendReference(node.childForFieldName("function"), CALL_STEP);
    case "subscript":
      return extendReference(node.childForFieldName("value"), SUBSCRIPT_STEP);
    case "await":
      return extendReference(node.namedChild(0), AWAIT_STEP);
    default:
      return undefined;
  }
}

function extendReference(target: SyntaxNode | null, step: string): PythonReference | undefined {
  const reference = target ? readReference(target) : undefined;
  return reference && { root: reference.root, path: [...reference.path, step] };
}
