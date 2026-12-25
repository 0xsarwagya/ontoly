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

/** Where names bind: a module (its script id), a function body or a class body. */
export interface PythonScope {
  readonly id: string;
  readonly ownerId: string;
  readonly file: string;
  // The function or module around it; a class body is never the parent, because functions do not see its names.
  readonly parentId?: string | undefined;
  // For a method, the class body that its annotations are evaluated in.
  readonly classScopeId?: string | undefined;
}

/** One way a scope binds a name; annotation and value are both unset when the bound value is unknown. */
export interface PythonBinding {
  readonly scopeId: string;
  readonly name: string;
  readonly annotation?: string | undefined;
  readonly value?: PythonExpression | undefined;
  // A parameter's value is its default.
  readonly isParameter?: boolean | undefined;
  // The arguments of the outermost call, when the value is one.
  readonly callArguments?: readonly PythonCallArgument[] | undefined;
}

/** An assignment to an attribute or item of a name, such as `router.prefix = value` or `options["prefix"] = value`. */
export interface PythonMutation {
  readonly scopeId: string;
  readonly target: PythonReference;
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
  readonly mutations: PythonMutation[];
  readonly globalNames: Set<string>;
}

// Longer chains and concatenations count as unknown, which keeps generated code from slowing a build.
const MAX_REFERENCE_STEPS = 64;
const MAX_EXPRESSION_PARTS = 64;
const MAX_CHAINED_TARGETS = 64;

const IMPLICIT_RECEIVERS = new Set(["self", "cls"]);

/** Visits a tree in source order without recursion; `visit` returns the children's state, or undefined to skip them. */
export function walkSyntax<State>(
  root: SyntaxNode,
  rootState: State,
  visit: (node: SyntaxNode, state: State) => State | undefined,
): void {
  const pending = [{ node: root, state: rootState }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const state = visit(next.node, next.state);
    if (state === undefined) continue;
    for (const node of [...next.node.namedChildren].reverse()) {
      pending.push({ node, state });
    }
  }
}

export function scopeIdOf(file: string, definition: SyntaxNode): string {
  return `${file}#${definition.startPosition.row + 1}:${definition.startPosition.column}`;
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
    ctx.bindings.push({ scopeId: scope.id, name: parameter.name, annotation, value: parameter.defaultExpression, isParameter: true });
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
      bindUnknownNames(ctx, scope, node);
      break;
    case "nonlocal_statement":
      recordNonlocals(ctx, node, scope);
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

/** Records the names a module or class body binds, including those in `if`, `try`, `with` and loop blocks. */
export function recordBlockBindings(ctx: ScopeContext, block: SyntaxNode, scope: PythonScope): void {
  walkSyntax(block, scope, (node) => {
    recordBindings(ctx, node, scope);
    return node.type === "function_definition" || node.type === "class_definition" ? undefined : scope;
  });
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

// The declaration does not say which enclosing function owns the name, so it is unknown in all of them.
function recordNonlocals(ctx: ScopeContext, node: SyntaxNode, scope: PythonScope): void {
  const scopesById = new Map(ctx.scopes.map((item) => [item.id, item]));
  for (let current: PythonScope | undefined = scope; current?.parentId; current = scopesById.get(current.parentId)) {
    bindUnknownNames(ctx, current, node);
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
  } else {
    bindUnknownNames(ctx, scope, target);
  }
}

/** The value of an assignment, also through a chain such as `first = second = value`. */
export function assignedValue(assignment: SyntaxNode): SyntaxNode | null {
  let value = assignment.childForFieldName("right");
  for (let count = 1; value?.type === "assignment"; count++) {
    if (count >= MAX_CHAINED_TARGETS) return null;
    value = value.childForFieldName("right");
  }
  return value;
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
  if (!target) return;
  walkSyntax(target, scope, (node) => {
    if (node.type === "attribute" || node.type === "subscript") {
      recordMutation(ctx, scope, node);
      return undefined;
    }
    if (node.type === "identifier") ctx.bindings.push({ scopeId: scope.id, name: node.text });
    return scope;
  });
}

function recordMutation(ctx: ScopeContext, scope: PythonScope, node: SyntaxNode): void {
  const target = readReference(node);
  if (target) ctx.mutations.push({ scopeId: scope.id, target });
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
export function readExpression(root: SyntaxNode): PythonExpression | undefined {
  const parts: (string | PythonReference)[] = [];
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const operands = joinedOperands(node);
    if (operands) {
      for (const operand of [...operands].reverse()) pending.push(operand);
      continue;
    }
    const read = node.type === "string" ? readString(node) : readReferencePart(node);
    if (!read || parts.length + read.length > MAX_EXPRESSION_PARTS) return undefined;
    parts.push(...read);
  }
  return parts.length > 0 ? parts : undefined;
}

// `(text)`, `"a" "b"` and `first + second` read as their operands in order.
function joinedOperands(node: SyntaxNode): readonly SyntaxNode[] | undefined {
  if (node.type === "binary_operator") {
    const operands = [node.childForFieldName("left"), node.childForFieldName("right")];
    const isConcatenation = node.childForFieldName("operator")?.text === "+";
    return isConcatenation ? operands.filter((operand) => operand !== null) : undefined;
  }
  if (node.type !== "parenthesized_expression" && node.type !== "concatenated_string") return undefined;
  return withoutComments(node);
}

function withoutComments(node: SyntaxNode): readonly SyntaxNode[] {
  return node.namedChildren.filter((child) => child.type !== "comment");
}

function readReferencePart(node: SyntaxNode): PythonExpression | undefined {
  const reference = readReference(node);
  return reference && [reference];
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
  const [expression, ...others] = part.namedChildren;
  return expression && others.length === 0 ? readReference(expression) : undefined;
}

function readStringContent(content: SyntaxNode): string | undefined {
  if (content.namedChildren.some((child) => child.type === "escape_sequence")) return undefined;
  const hasEscapedBraces = content.namedChildren.some((child) => child.type === "escape_interpolation");
  return hasEscapedBraces ? content.text.replaceAll("{{", "{").replaceAll("}}", "}") : content.text;
}

/** Undefined for anything that is not a chain of attributes, calls, subscripts and awaits on one name. */
export function readReference(expression: SyntaxNode): PythonReference | undefined {
  const steps: string[] = [];
  let node: SyntaxNode | null | undefined = expression;
  while (node && steps.length <= MAX_REFERENCE_STEPS) {
    switch (node.type) {
      case "identifier":
        return { root: node.text, path: steps.reverse() };
      case "none":
        return { root: NONE_ROOT, path: steps.reverse() };
      case "parenthesized_expression":
        node = withoutComments(node)[0];
        break;
      case "attribute":
        steps.push(node.childForFieldName("attribute")?.text ?? "");
        node = node.childForFieldName("object");
        break;
      case "call":
        steps.push(CALL_STEP);
        node = node.childForFieldName("function");
        break;
      case "subscript":
        steps.push(SUBSCRIPT_STEP);
        node = node.childForFieldName("value");
        break;
      case "await":
        steps.push(AWAIT_STEP);
        node = node.namedChild(0);
        break;
      default:
        return undefined;
    }
  }
  return undefined;
}
