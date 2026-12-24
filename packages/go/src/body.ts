import { createNodeId } from "@0xsarwagya/ontoly-core";
import type { GoCall } from "./index";
import { CHAIN_NODES, createSpan, describeCall, findChainOperand, listFields, listNamed, type SyntaxNode } from "./syntax";
import {
  addValue,
  GoScope,
  NIL_VALUE,
  UNKNOWN_VALUE,
  type GoTypeReference,
  type GoValueId,
  type MutableGoValueFlow,
} from "./values";

type NodeVisitor = (node: SyntaxNode, scope: GoScope) => GoValueId;

const MAX_EXPRESSION_LENGTH = 200;
/** Deeper code, which only a generator writes, is read once the code around it is done. */
const MAX_NESTING = 500;
const LIST_TYPE_NODES = new Set(["slice_type", "array_type", "implicit_length_array_type", "map_type"]);
const TYPE_NODES = [
  "type_identifier",
  "qualified_type",
  "generic_type",
  "pointer_type",
  "slice_type",
  "array_type",
  "map_type",
  "channel_type",
  "function_type",
  "struct_type",
  "interface_type",
];
const BLOCK_NODES = [
  "block",
  "if_statement",
  "expression_switch_statement",
  "select_statement",
  "expression_case",
  "default_case",
  "communication_case",
];

export interface GoBodyContext {
  readonly file: string;
  readonly calls: GoCall[];
  readonly flow: MutableGoValueFlow;
}

interface ChainLink {
  readonly node: SyntaxNode;
  readonly callIndex?: number | undefined;
}

interface DeferredNode {
  readonly node: SyntaxNode;
  readonly scope: GoScope;
  readonly returnOwner: string;
}

/** Records the calls of one function, or of one package-level initializer, and what their operands refer to. */
export class GoBodyAnalyzer {
  readonly #context: GoBodyContext;
  readonly #callOwnerId: string;
  /** The function whose `return` statements are being read: the declaration, or the innermost literal. */
  #returnOwner: string;
  #nesting = 0;
  readonly #deferred: DeferredNode[] = [];
  readonly #visitors: ReadonlyMap<string, NodeVisitor>;

  constructor(context: GoBodyContext, callOwnerId: string) {
    this.#context = context;
    this.#callOwnerId = callOwnerId;
    this.#returnOwner = callOwnerId;
    this.#visitors = this.#createVisitors();
  }

  declareParameters(node: SyntaxNode | null, owner: string, scope: GoScope): void {
    let index = 0;
    for (const declaration of listNamed(node)) {
      const isVariadic = declaration.type === "variadic_parameter_declaration";
      const typeText = declaration.childForFieldName("type")?.text ?? "";
      const type = this.#typeReference(isVariadic ? `[]${typeText}` : typeText, scope);
      const names = listFields(declaration, "name");
      for (const nameNode of names) {
        const name = nameNode.text;
        const parameter = addValue(this.#context.flow, { kind: "parameter", owner, index, name, type });
        this.#declareVariable(name, scope, { type, assigned: [parameter] });
        index += 1;
      }
      if (names.length === 0) index += 1;
    }
  }

  /** Declares names whose value the caller sets, such as a receiver or named results. */
  declareTyped(node: SyntaxNode | null, scope: GoScope): void {
    if (node?.type !== "parameter_list") return;
    for (const declaration of listNamed(node)) {
      const type = this.#typeReference(declaration.childForFieldName("type")?.text ?? "", scope);
      for (const name of listFields(declaration, "name")) {
        this.#declareVariable(name.text, scope, { type, assigned: [] });
      }
    }
  }

  // Parameters share the scope of the body block, so `x, err := f()` assigns to a parameter `x`.
  visitBody(body: SyntaxNode, scope: GoScope): void {
    this.#visitChildren(body, scope);
    this.#visitDeferred();
  }

  /** Reads the initial values of package-level variables. */
  visitInitializer(node: SyntaxNode | null, count: number, scope: GoScope): readonly GoValueId[] {
    const values = this.#visitValues(node, count, scope);
    this.#visitDeferred();
    return values;
  }

  #visitValues(node: SyntaxNode | null, count: number, scope: GoScope): readonly GoValueId[] {
    const values = listNamed(node).map((child) => this.#visit(child, scope));
    if (values.length === count) return values;
    const operand = values.length === 1 ? values[0] : undefined;
    return Array.from({ length: count }, (_, index) =>
      operand === undefined ? UNKNOWN_VALUE : addValue(this.#context.flow, { kind: "result", operand, index }));
  }

  #createVisitors(): ReadonlyMap<string, NodeVisitor> {
    return new Map<string, NodeVisitor>([
      ...TYPE_NODES.map((type): [string, NodeVisitor] => [type, (node, scope) => this.#visitType(node, scope)]),
      ...BLOCK_NODES.map((type): [string, NodeVisitor] => [type, (node, scope) =>
        this.#visitChildren(node, new GoScope(scope))]),
      ["identifier", (node, scope) => this.#findName(node.text, scope)],
      ["nil", () => NIL_VALUE],
      ["interpreted_string_literal", (node) => this.#visitText(node)],
      ["raw_string_literal", (node) => this.#visitText(node)],
      ["unary_expression", (node, scope) => this.#visitUnary(node, scope)],
      ...[...CHAIN_NODES].map((type): [string, NodeVisitor] => [type, (node, scope) => this.#visitChain(node, scope)]),
      ["type_conversion_expression", (node, scope) => this.#visitConversion(node, scope)],
      ["composite_literal", (node, scope) => this.#visitComposite(node, scope)],
      ["func_literal", (node, scope) => this.#visitFunctionLiteral(node, scope)],
      ["short_var_declaration", (node, scope) => this.#visitShortDeclaration(node, scope)],
      ["var_spec", (node, scope) => this.#visitVariableSpec(node, scope)],
      ["const_spec", (node, scope) => this.#visitVariableSpec(node, scope)],
      ["type_declaration", (node, scope) => this.#visitLocalTypes(node, scope)],
      ["assignment_statement", (node, scope) => this.#visitAssignment(node, scope)],
      ["for_statement", (node, scope) => this.#visitChildren(node, new GoScope(scope))],
      ["range_clause", (node, scope) => this.#visitRange(node, scope)],
      ["receive_statement", (node, scope) => this.#visitReceive(node, scope)],
      ["type_switch_statement", (node, scope) => this.#visitTypeSwitch(node, scope)],
      ["return_statement", (node, scope) => this.#visitReturn(node, scope)],
    ]);
  }

  #visit(node: SyntaxNode | null | undefined, scope: GoScope): GoValueId {
    if (!node) return UNKNOWN_VALUE;
    if (this.#nesting >= MAX_NESTING) {
      this.#deferred.push({ node, scope, returnOwner: this.#returnOwner });
      return UNKNOWN_VALUE;
    }
    const visitor = this.#visitors.get(node.type);
    this.#nesting += 1;
    const valueId = visitor ? visitor(node, scope) : this.#visitChildren(node, scope);
    this.#nesting -= 1;
    return valueId;
  }

  #visitDeferred(): void {
    const enclosingOwner = this.#returnOwner;
    for (let next = this.#deferred.shift(); next; next = this.#deferred.shift()) {
      this.#returnOwner = next.returnOwner;
      this.#visit(next.node, next.scope);
    }
    this.#returnOwner = enclosingOwner;
  }

  // Outer calls are recorded on the way in, so calls stay in source order.
  #visitChain(chain: SyntaxNode, scope: GoScope): GoValueId {
    const links: ChainLink[] = [];
    let node: SyntaxNode | null | undefined = chain;
    while (node && CHAIN_NODES.has(node.type)) {
      const callIndex: number | undefined = node.type === "call_expression"
        ? this.#recordCall(node, describeCall(node))
        : undefined;
      links.push({ node, callIndex });
      node = findChainOperand(node);
    }
    return links.reduceRight((operand, link) => this.#completeLink(link, operand, scope), this.#visit(node, scope));
  }

  #completeLink({ node, callIndex }: ChainLink, operand: GoValueId, scope: GoScope): GoValueId {
    switch (node.type) {
      case "call_expression": {
        const callArguments = listNamed(node.childForFieldName("arguments")).map((argument) => this.#visit(argument, scope));
        return callIndex === undefined ? UNKNOWN_VALUE : this.#completeCall(callIndex, operand, callArguments);
      }
      case "selector_expression":
        return addValue(this.#context.flow, { kind: "selection", operand, name: node.childForFieldName("field")?.text ?? "" });
      case "index_expression":
        for (const index of listNamed(node).slice(1)) this.#visit(index, scope);
        return addValue(this.#context.flow, { kind: "element", operand });
      case "slice_expression":
        for (const bound of listNamed(node).slice(1)) this.#visit(bound, scope);
        return operand;
      case "type_assertion_expression":
        return this.#typedValue(node.childForFieldName("type"), scope);
      case "binary_expression":
        return this.#completeBinary(node, operand, scope);
      default:
        return operand;
    }
  }

  #completeBinary(node: SyntaxNode, left: GoValueId, scope: GoScope): GoValueId {
    const right = this.#visit(node.childForFieldName("right"), scope);
    const isConcatenation = node.childForFieldName("operator")?.text === "+";
    return isConcatenation ? addValue(this.#context.flow, { kind: "concatenation", left, right }) : UNKNOWN_VALUE;
  }

  #visitChildren(node: SyntaxNode, scope: GoScope): GoValueId {
    for (const child of listNamed(node)) this.#visit(child, scope);
    return UNKNOWN_VALUE;
  }

  #visitType(node: SyntaxNode, scope: GoScope): GoValueId {
    return addValue(this.#context.flow, { kind: "type", type: this.#typeReference(node.text, scope) });
  }

  #findName(name: string, scope: GoScope): GoValueId {
    const declared = scope.findValue(name);
    if (declared !== undefined) return declared;
    if (scope.localTypes.some((type) => type.name === name)) {
      return addValue(this.#context.flow, { kind: "type", type: this.#typeReference(name, scope) });
    }
    return addValue(this.#context.flow, { kind: "name", file: this.#context.file, name });
  }

  #visitText(node: SyntaxNode): GoValueId {
    const text = node.text.slice(1, -1);
    const hasEscapes = node.type === "interpreted_string_literal" && text.includes("\\");
    return hasEscapes ? UNKNOWN_VALUE : addValue(this.#context.flow, { kind: "text", text });
  }

  // Pointers are left out of the model: `&x` and `*x` have the methods and fields of `x`.
  #visitUnary(node: SyntaxNode, scope: GoScope): GoValueId {
    const operand = this.#visit(node.childForFieldName("operand"), scope);
    const operator = node.childForFieldName("operator")?.text;
    if (operator === "&") this.#markAddressTaken(operand);
    if (operator === "&" || operator === "*") return operand;
    return operator === "<-" ? addValue(this.#context.flow, { kind: "element", operand }) : UNKNOWN_VALUE;
  }

  // Whoever holds the address can set the value, as `flag.StringVar(&prefix, …)` does.
  #markAddressTaken(target: GoValueId): void {
    const { flow, file } = this.#context;
    const value = flow.values[target];
    if (value?.kind === "variable") value.assigned.push(UNKNOWN_VALUE);
    if (value?.kind === "name" || value?.kind === "selection") flow.assignments.push({ file, target, value: UNKNOWN_VALUE });
  }

  // tree-sitter reads `Func[T](x)` as a conversion, so a generic one is recorded as a call.
  #visitConversion(node: SyntaxNode, scope: GoScope): GoValueId {
    const type = node.childForFieldName("type");
    const base = type?.type === "generic_type" ? type.childForFieldName("type") : null;
    if (!base) {
      this.#visit(node.childForFieldName("operand"), scope);
      return this.#typedValue(type, scope);
    }

    const [first = "", second] = base.text.split(".");
    const callIndex = this.#recordCall(node, {
      calleeName: base.text,
      ...(second ? { receiverName: first, methodName: second } : {}),
      argumentCount: 1,
    });
    const packageOrFunction = this.#findName(first, scope);
    const callee = second
      ? addValue(this.#context.flow, { kind: "selection", operand: packageOrFunction, name: second })
      : packageOrFunction;
    const argument = this.#visit(node.childForFieldName("operand"), scope);
    return this.#completeCall(callIndex, callee, [argument]);
  }

  // Reserves the call's place before its operands are read, so calls stay in source order.
  #recordCall(node: SyntaxNode, callee: Pick<GoCall, "calleeName" | "receiverName" | "methodName" | "argumentCount">): number {
    const { file, calls, flow } = this.#context;
    calls.push({
      id: createNodeId({
        type: "Function",
        name: `call:${file}:${callee.calleeName ?? "unknown"}`,
        file,
        signature: `${this.#callOwnerId}:${node.startPosition.row}:${node.startPosition.column}`,
      }),
      file,
      ownerId: this.#callOwnerId,
      expression: node.text.slice(0, MAX_EXPRESSION_LENGTH),
      calleeName: callee.calleeName,
      receiverName: callee.receiverName,
      methodName: callee.methodName,
      argumentCount: callee.argumentCount,
      span: createSpan(file, node),
    });
    flow.calls.push({ callee: UNKNOWN_VALUE, arguments: [] });
    return calls.length - 1;
  }

  #completeCall(callIndex: number, callee: GoValueId, callArguments: readonly GoValueId[]): GoValueId {
    this.#context.flow.calls[callIndex] = { callee, arguments: callArguments };
    return addValue(this.#context.flow, { kind: "call", callIndex });
  }

  #visitComposite(node: SyntaxNode, scope: GoScope): GoValueId {
    const typeNode = node.childForFieldName("type");
    this.#visitLiteralBody(node.childForFieldName("body"), typeNode, scope);
    return addValue(this.#context.flow, { kind: "typed", type: this.#typeReference(typeNode?.text ?? "", scope) });
  }

  #visitLiteralBody(body: SyntaxNode | null, typeNode: SyntaxNode | null, scope: GoScope, depth = 0): void {
    const isList = typeNode !== null && LIST_TYPE_NODES.has(typeNode.type);
    const elementType = isList ? typeNode.childForFieldName("element") ?? typeNode.childForFieldName("value") : null;
    const elementDepth = isList ? 0 : depth + 1;
    const fields = listNamed(body).map((element) => {
      const key = element.type === "keyed_element" ? element.childForFieldName("key") : null;
      // A bare identifier key is a field name far more often than a variable; neither holds a call.
      if (listNamed(key)[0]?.type !== "identifier") this.#visit(key, scope);
      const value = this.#visitElement(key ? element.childForFieldName("value") : element, elementType ?? typeNode, scope, elementDepth);
      return { name: key?.text, value };
    });
    if (isList) return;
    this.#context.flow.structLiterals.push({ structType: this.#typeReference(typeNode?.text ?? "", scope), depth, fields });
  }

  // The elements of a list or map literal may leave out their type: `[]Point{{1, 2}}`.
  #visitElement(element: SyntaxNode | null, typeNode: SyntaxNode | null, scope: GoScope, depth: number): GoValueId {
    const value = element?.type === "literal_element" ? listNamed(element)[0] : element;
    if (value?.type !== "literal_value" || this.#nesting >= MAX_NESTING) return this.#visit(value, scope);
    this.#nesting += 1;
    this.#visitLiteralBody(value, typeNode, scope, depth);
    this.#nesting -= 1;
    return UNKNOWN_VALUE;
  }

  #visitFunctionLiteral(node: SyntaxNode, scope: GoScope): GoValueId {
    const owner = `${this.#context.file}:${node.startPosition.row}:${node.startPosition.column}`;
    const parameters = node.childForFieldName("parameters");
    const result = node.childForFieldName("result");
    const type = this.#typeReference(`func${parameters?.text ?? "()"} ${result?.text ?? ""}`, scope);
    const functionScope = new GoScope(scope);
    this.declareParameters(parameters, owner, functionScope);
    this.declareTyped(result, functionScope);

    const enclosingOwner = this.#returnOwner;
    this.#returnOwner = owner;
    const body = node.childForFieldName("body");
    if (body) this.#visitChildren(body, functionScope);
    this.#returnOwner = enclosingOwner;
    return addValue(this.#context.flow, { kind: "function", owner, type });
  }

  #visitShortDeclaration(node: SyntaxNode, scope: GoScope): GoValueId {
    const names = listNamed(node.childForFieldName("left"));
    const values = this.#visitValues(node.childForFieldName("right"), names.length, scope);
    names.forEach((name, index) => this.#declareOrAssign(name.text, values[index] ?? UNKNOWN_VALUE, scope));
    return UNKNOWN_VALUE;
  }

  #visitVariableSpec(node: SyntaxNode, scope: GoScope): GoValueId {
    const names = listFields(node, "name");
    const typeNode = node.childForFieldName("type");
    const type = typeNode ? this.#typeReference(typeNode.text, scope) : undefined;
    const valueNode = node.childForFieldName("value");
    const values = valueNode ? this.#visitValues(valueNode, names.length, scope) : [];
    names.forEach((name, index) => {
      const value = values[index];
      this.#declareVariable(name.text, scope, { type, assigned: value === undefined ? [] : [value] });
    });
    return UNKNOWN_VALUE;
  }

  #visitLocalTypes(node: SyntaxNode, scope: GoScope): GoValueId {
    for (const declaration of listNamed(node)) {
      const name = declaration.childForFieldName("name")?.text;
      if (name) scope.declareType(name, declaration.childForFieldName("type")?.text ?? "");
    }
    return UNKNOWN_VALUE;
  }

  #visitAssignment(node: SyntaxNode, scope: GoScope): GoValueId {
    const targets = listNamed(node.childForFieldName("left"));
    const targetIds = targets.map((target) => this.#visit(target, scope));
    const values = this.#visitValues(node.childForFieldName("right"), targets.length, scope);
    const isPlain = node.childForFieldName("operator")?.text === "=";
    targets.forEach((target, index) => {
      const value = isPlain ? values[index] ?? UNKNOWN_VALUE : UNKNOWN_VALUE;
      this.#assign(target, targetIds[index] ?? UNKNOWN_VALUE, value, scope);
    });
    return UNKNOWN_VALUE;
  }

  #assign(targetNode: SyntaxNode, target: GoValueId, value: GoValueId, scope: GoScope): void {
    const { flow, file } = this.#context;
    const assigned = flow.values[target];
    if (assigned?.kind === "variable" && targetNode.type === "identifier") {
      const isConditional = scope.findOwnValue(targetNode.text) !== target;
      if (isConditional && assigned.assigned.length === 0) assigned.assigned.push(NIL_VALUE);
      assigned.assigned.push(value);
    } else if (assigned?.kind === "name" || assigned?.kind === "selection") {
      flow.assignments.push({ file, target, value });
    }
  }

  #visitRange(node: SyntaxNode, scope: GoScope): GoValueId {
    const left = node.childForFieldName("left");
    const operand = this.#visit(node.childForFieldName("right"), scope);
    const [first, second] = [
      addValue(this.#context.flow, { kind: "key", operand }),
      addValue(this.#context.flow, { kind: "element", operand }),
    ];
    this.#bindClause(left, [first, second], scope);
    return UNKNOWN_VALUE;
  }

  #visitReceive(node: SyntaxNode, scope: GoScope): GoValueId {
    const received = this.#visit(node.childForFieldName("right"), scope);
    this.#bindClause(node.childForFieldName("left"), [received, UNKNOWN_VALUE], scope);
    return UNKNOWN_VALUE;
  }

  #bindClause(left: SyntaxNode | null, values: readonly GoValueId[], scope: GoScope): void {
    const isDeclaration = left?.parent?.children.some((child) => child.type === ":=") ?? false;
    listNamed(left).forEach((target, index) => {
      const value = values[index] ?? UNKNOWN_VALUE;
      if (isDeclaration) {
        this.#declareVariable(target.text, scope, { assigned: [value] });
      } else {
        this.#assign(target, this.#visit(target, scope), value, scope);
      }
    });
  }

  #visitTypeSwitch(node: SyntaxNode, scope: GoScope): GoValueId {
    const switchScope = new GoScope(scope);
    this.#visit(node.childForFieldName("initializer"), switchScope);
    const operand = this.#visit(node.childForFieldName("value"), switchScope);
    const alias = listNamed(node.childForFieldName("alias"))[0]?.text;

    for (const clause of listNamed(node).filter((child) => child.type === "type_case" || child.type === "default_case")) {
      const clauseScope = new GoScope(switchScope);
      const types = listFields(clause, "type");
      if (alias) {
        const value = types.length === 1 ? this.#typedValue(types[0], clauseScope) : operand;
        this.#declareVariable(alias, clauseScope, { assigned: [value] });
      }
      const typeIds = new Set(types.map((type) => type.id));
      for (const statement of listNamed(clause)) {
        if (!typeIds.has(statement.id)) this.#visit(statement, clauseScope);
      }
    }
    return UNKNOWN_VALUE;
  }

  #visitReturn(node: SyntaxNode, scope: GoScope): GoValueId {
    const values = listNamed(listNamed(node)[0]).map((value) => this.#visit(value, scope));
    this.#context.flow.returns.push({ owner: this.#returnOwner, values });
    return UNKNOWN_VALUE;
  }

  // `:=` assigns to a name its own block already declares, and declares the others.
  #declareOrAssign(name: string, value: GoValueId, scope: GoScope): void {
    const declared = this.#context.flow.values[scope.findOwnValue(name) ?? UNKNOWN_VALUE];
    if (declared?.kind === "variable") {
      declared.assigned.push(value);
    } else {
      this.#declareVariable(name, scope, { assigned: [value] });
    }
  }

  #declareVariable(
    name: string,
    scope: GoScope,
    variable: { readonly type?: GoTypeReference | undefined; readonly assigned: GoValueId[] },
  ): void {
    if (name === "_") return;
    scope.declareValue(name, addValue(this.#context.flow, { kind: "variable", name, ...variable }));
  }

  #typedValue(node: SyntaxNode | null | undefined, scope: GoScope): GoValueId {
    return node
      ? addValue(this.#context.flow, { kind: "typed", type: this.#typeReference(node.text, scope) })
      : UNKNOWN_VALUE;
  }

  #typeReference(text: string, scope: GoScope): GoTypeReference {
    return { text, file: this.#context.file, localTypes: scope.localTypes };
  }
}
