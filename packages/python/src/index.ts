import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import Parser from "tree-sitter";
import Python from "tree-sitter-python";
import {
  createNodeId,
  normalizePath,
  stableHash,
  type SourceSpan,
} from "@0xsarwagya/ontoly-core";
import {
  assignedValue,
  dropGlobalNames,
  openFunctionScope,
  readArguments,
  readExpression,
  readReference,
  recordBindings,
  recordBlockBindings,
  scopeIdOf,
  walkSyntax,
  type PythonBinding,
  type PythonCallArgument,
  type PythonExpression,
  type PythonMutation,
  type PythonReference,
  type PythonScope,
  type ScopeContext,
} from "./bindings";

export {
  AWAIT_STEP,
  CALL_STEP,
  NONE_ROOT,
  SUBSCRIPT_STEP,
  type PythonBinding,
  type PythonCallArgument,
  type PythonExpression,
  type PythonMutation,
  type PythonReference,
  type PythonScope,
} from "./bindings";

export const PYTHON_SEMANTIC_MODEL_VERSION = "1.3.0";
export const PYTHON_ANALYZER_NAME = "python";
export const PYTHON_ANALYZER_VERSION = "0.1.0";

export interface AnalyzePythonProjectInput {
  readonly root: string;
  readonly files: readonly string[];
  readonly sourceProvider?: ((path: string) => string | undefined) | undefined;
}

export interface PythonProject {
  readonly version: string;
  readonly root: string;
  readonly files: readonly PythonSourceFile[];
  readonly classes: readonly PythonClass[];
  readonly functions: readonly PythonFunction[];
  readonly methods: readonly PythonMethod[];
  readonly imports: readonly PythonImport[];
  readonly variables: readonly PythonVariable[];
  readonly decorators: readonly PythonDecorator[];
  // Decorators of functions declared inside a function or a nested class, which have no node of their own.
  readonly nestedDecorators: readonly PythonDecorator[];
  readonly scopes: readonly PythonScope[];
  readonly bindings: readonly PythonBinding[];
  readonly mutations: readonly PythonMutation[];
  readonly calls: readonly PythonCall[];
  readonly assignments: readonly PythonAssignment[];
  readonly instanceAttributes: readonly PythonInstanceAttribute[];
  readonly diagnostics: readonly PythonDiagnostic[];
  readonly metadata: PythonSemanticModelMetadata;
}

export interface PythonSemanticModelMetadata {
  readonly fileCount: number;
  readonly parseErrors: number;
}

export interface PythonSourceFile {
  readonly id: string;
  readonly file: string;
  readonly absoluteFile: string;
  readonly span: SourceSpan;
}

export interface PythonClass {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly bases: readonly string[];
  // A base that is not a name, such as `declarative_base()`, is missing from `bases`.
  readonly hasComputedBase?: boolean | undefined;
  readonly decorators: readonly PythonDecorator[];
  readonly exported: boolean;
}

export interface PythonFunction {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly async: boolean;
  readonly parameters: readonly PythonParameter[];
  readonly returnAnnotation?: string | undefined;
  readonly scopeId?: string | undefined;
  // Every returned value; an entry is undefined when it is unknown.
  readonly returnValues?: readonly (PythonExpression | undefined)[] | undefined;
  readonly decorators: readonly PythonDecorator[];
  readonly exported: boolean;
}

export interface PythonMethod {
  readonly id: string;
  readonly name: string;
  readonly classId: string;
  readonly className: string;
  readonly methodName: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly async: boolean;
  readonly static: boolean;
  readonly classmethod: boolean;
  readonly property: boolean;
  readonly parameters: readonly PythonParameter[];
  readonly returnAnnotation?: string | undefined;
  readonly scopeId?: string | undefined;
  // Every returned value; an entry is undefined when it is unknown.
  readonly returnValues?: readonly (PythonExpression | undefined)[] | undefined;
  readonly decorators: readonly PythonDecorator[];
}

export interface PythonParameter {
  readonly name: string;
  readonly annotation?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly defaultExpression?: PythonExpression | undefined;
  readonly kind: "positional" | "keyword" | "star" | "double_star";
}

export interface PythonImport {
  readonly id: string;
  readonly file: string;
  readonly form: "import" | "from";
  readonly module: string;
  readonly names: readonly PythonImportName[];
  readonly relative: boolean;
  readonly relativeLevel: number;
  readonly span: SourceSpan;
}

export interface PythonImportName {
  readonly name: string;
  readonly alias?: string | undefined;
}

export interface PythonVariable {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly annotation?: string | undefined;
  readonly ownerId?: string | undefined;
}

export interface PythonDecorator {
  readonly id: string;
  readonly name: string;
  readonly expression: string;
  readonly arguments: readonly string[];
  readonly reference?: PythonReference | undefined;
  readonly callArguments?: readonly PythonCallArgument[] | undefined;
  readonly scopeId?: string | undefined;
  readonly targetId: string;
  readonly file: string;
  readonly span: SourceSpan;
}

export interface PythonCall {
  readonly id: string;
  readonly file: string;
  readonly ownerId: string;
  readonly expression: string;
  readonly calleeName?: string | undefined;
  readonly receiverName?: string | undefined;
  readonly methodName?: string | undefined;
  readonly argumentCount: number;
  readonly scopeId?: string | undefined;
  readonly reference?: PythonReference | undefined;
  readonly arguments?: readonly PythonCallArgument[] | undefined;
  readonly span: SourceSpan;
}

export interface PythonAssignment {
  readonly id: string;
  readonly file: string;
  readonly target: string;
  readonly annotation?: string | undefined;
  readonly valueExpression?: string | undefined;
  readonly ownerId?: string | undefined;
  readonly span: SourceSpan;
}

// One binding of `self.<name>` in a method or `<name>` in the class body; annotation and value are unset when unknown.
export interface PythonInstanceAttribute {
  readonly classId: string;
  readonly name: string;
  readonly file: string;
  readonly span: SourceSpan;
  readonly annotation?: string | undefined;
  readonly scopeId?: string | undefined;
  readonly value?: PythonExpression | undefined;
}

export interface PythonDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly file: string;
  readonly span?: SourceSpan | undefined;
}

type SyntaxNode = Parser.SyntaxNode;

interface FileContext extends ScopeContext {
  readonly root: string;
  readonly absoluteFile: string;
  readonly returnValues: Map<string, (PythonExpression | undefined)[]>;
  readonly nestedDecorators: PythonDecorator[];
  readonly sourceFiles: PythonSourceFile[];
  readonly classes: PythonClass[];
  readonly functions: PythonFunction[];
  readonly methods: PythonMethod[];
  readonly imports: PythonImport[];
  readonly variables: PythonVariable[];
  readonly decorators: PythonDecorator[];
  readonly calls: PythonCall[];
  readonly assignments: PythonAssignment[];
  readonly instanceAttributes: PythonInstanceAttribute[];
  readonly diagnostics: PythonDiagnostic[];
}

let sharedParser: Parser | undefined;

function getParser(): Parser {
  if (!sharedParser) {
    sharedParser = new Parser();
    sharedParser.setLanguage(Python);
  }
  return sharedParser;
}

export function analyzePythonProject(input: AnalyzePythonProjectInput): PythonProject {
  const parser = getParser();
  const sourceFiles: PythonSourceFile[] = [];
  const classes: PythonClass[] = [];
  const functions: PythonFunction[] = [];
  const methods: PythonMethod[] = [];
  const imports: PythonImport[] = [];
  const variables: PythonVariable[] = [];
  const decorators: PythonDecorator[] = [];
  const nestedDecorators: PythonDecorator[] = [];
  const scopes: PythonScope[] = [];
  const bindings: PythonBinding[] = [];
  const mutations: PythonMutation[] = [];
  const calls: PythonCall[] = [];
  const assignments: PythonAssignment[] = [];
  const instanceAttributes: PythonInstanceAttribute[] = [];
  const diagnostics: PythonDiagnostic[] = [];
  let parseErrors = 0;

  for (const filePath of input.files) {
    const absoluteFile = isAbsolute(filePath) ? filePath : join(input.root, filePath);
    const file = normalizePath(relative(input.root, absoluteFile));

    let source: string | undefined;
    if (input.sourceProvider) {
      source = input.sourceProvider(absoluteFile) ?? input.sourceProvider(filePath);
    }
    if (source === undefined) {
      try {
        source = readFileSync(absoluteFile, "utf-8");
      } catch {
        diagnostics.push({
          code: "python-read-error",
          message: `Failed to read file: ${file}`,
          file,
        });
        continue;
      }
    }

    const tree = parser.parse(source);
    if (tree.rootNode.hasError) {
      parseErrors++;
    }

    const lines = source.split("\n");
    const totalLines = lines.length;
    const lastLineLength = lines[totalLines - 1]?.length ?? 0;

    const moduleId = createNodeId({ type: "Script", name: file, file });
    const sourceFile: PythonSourceFile = {
      id: moduleId,
      file,
      absoluteFile,
      span: { file, startLine: 1, startColumn: 0, endLine: totalLines, endColumn: lastLineLength },
    };
    sourceFiles.push(sourceFile);

    const ctx: FileContext = {
      root: input.root,
      file,
      absoluteFile,
      moduleId,
      sourceFiles,
      classes,
      functions,
      methods,
      imports,
      variables,
      decorators,
      calls,
      assignments,
      instanceAttributes,
      diagnostics,
      scopes,
      bindings: [],
      mutations,
      globalNames: new Set(),
      returnValues: new Map(),
      nestedDecorators,
    };

    const moduleScope = { id: moduleId, ownerId: moduleId, file };
    scopes.push(moduleScope);
    recordBlockBindings(ctx, tree.rootNode, moduleScope);
    walkModule(ctx, tree.rootNode, moduleId);
    for (const binding of dropGlobalNames(ctx)) bindings.push(binding);
  }

  return {
    version: PYTHON_SEMANTIC_MODEL_VERSION,
    root: input.root,
    files: sourceFiles,
    classes,
    functions,
    methods,
    imports,
    variables,
    decorators,
    nestedDecorators,
    scopes,
    bindings,
    mutations,
    calls,
    assignments,
    instanceAttributes,
    diagnostics,
    metadata: { fileCount: sourceFiles.length, parseErrors },
  };
}

function nodeSpan(file: string, node: SyntaxNode): SourceSpan {
  return {
    file,
    startLine: node.startPosition.row + 1,
    startColumn: node.startPosition.column,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column,
  };
}

// Statements whose bodies still run at module level, e.g. `if TYPE_CHECKING:` or `try: import ujson`.
const MODULE_LEVEL_BLOCK_TYPES = new Set([
  "block",
  "if_statement",
  "elif_clause",
  "else_clause",
  "try_statement",
  "except_clause",
  "finally_clause",
  "with_statement",
  "for_statement",
  "while_statement",
  "match_statement",
  "case_clause",
]);

function walkModule(ctx: FileContext, moduleNode: SyntaxNode, ownerId: string): void {
  walkSyntax(moduleNode, ownerId, (node) => {
    const isBlock = node === moduleNode || MODULE_LEVEL_BLOCK_TYPES.has(node.type);
    if (isBlock) return ownerId;
    processTopLevelNode(ctx, node, ownerId);
    return undefined;
  });
}

function processTopLevelNode(ctx: FileContext, node: SyntaxNode, ownerId: string): void {
  switch (node.type) {
    case "import_statement":
      processImportStatement(ctx, node);
      break;
    case "import_from_statement":
      processImportFromStatement(ctx, node);
      break;
    case "class_definition":
      processClassDefinition(ctx, node, ownerId, []);
      break;
    case "function_definition":
      processFunctionDefinition(ctx, node, ownerId, [], undefined);
      break;
    case "decorated_definition":
      processDecoratedDefinition(ctx, node, ownerId);
      break;
    case "expression_statement": {
      const expr = node.namedChild(0);
      if (!expr) break;
      if (expr.type === "assignment") {
        processAssignment(ctx, expr, ownerId);
      }
      collectBodyFacts(ctx, expr, { id: ownerId, ownerId, file: ctx.file });
      break;
    }
  }
}

function processImportStatement(ctx: FileContext, node: SyntaxNode): void {
  for (const name of node.childrenForFieldName("name").map(importedName)) {
    ctx.imports.push({
      id: createNodeId({ type: "Import", name: `${ctx.file}:${name.name}`, file: ctx.file }),
      file: ctx.file,
      form: "import",
      module: name.name,
      names: [name],
      relative: false,
      relativeLevel: 0,
      span: nodeSpan(ctx.file, node),
    });
  }
}

function processImportFromStatement(ctx: FileContext, node: SyntaxNode): void {
  const moduleNode = node.childForFieldName("module_name");
  const relativeImport = moduleNode?.type === "relative_import" ? moduleNode : undefined;
  const relativeLevel = relativeImport?.namedChildren.find(c => c.type === "import_prefix")?.text.length ?? 0;
  const moduleName = relativeImport
    ? relativeImport.namedChildren.find(c => c.type === "dotted_name")?.text ?? ""
    : moduleNode?.text ?? "";
  const names = node.childrenForFieldName("name").map(importedName);
  if (node.namedChildren.some(c => c.type === "wildcard_import")) {
    names.push({ name: "*" });
  }
  const importedLabel = moduleName || names.map(n => n.name).join(",");

  ctx.imports.push({
    id: createNodeId({
      type: "Import",
      name: `${ctx.file}:${".".repeat(relativeLevel)}${importedLabel}`,
      file: ctx.file,
    }),
    file: ctx.file,
    form: "from",
    module: moduleName,
    names,
    relative: relativeImport !== undefined,
    relativeLevel,
    span: nodeSpan(ctx.file, node),
  });
}

function importedName(node: SyntaxNode): PythonImportName {
  if (node.type !== "aliased_import") return { name: node.text };
  return {
    name: node.childForFieldName("name")?.text ?? node.text,
    alias: node.childForFieldName("alias")?.text,
  };
}

function processClassDefinition(
  ctx: FileContext,
  node: SyntaxNode,
  ownerId: string,
  classDecorators: PythonDecorator[],
): void {
  const nameNode = node.namedChildren.find(c => c.type === "identifier");
  if (!nameNode) return;

  const className = nameNode.text;
  const classId = createNodeId({ type: "Class", name: className, file: ctx.file });

  const bases: string[] = [];
  let hasComputedBase = false;
  const argList = node.namedChildren.find(c => c.type === "argument_list");
  if (argList) {
    for (let i = 0; i < argList.namedChildCount; i++) {
      const arg = argList.namedChild(i)!;
      // `Repository[Item]` extends `Repository`.
      const base = arg.type === "subscript" ? arg.childForFieldName("value") ?? arg : arg;
      if (base.type === "identifier" || base.type === "attribute") {
        bases.push(base.text);
      } else if (arg.type !== "keyword_argument" && arg.type !== "comment") {
        hasComputedBase = true;
      }
    }
  }

  const cls: PythonClass = {
    id: classId,
    name: className,
    file: ctx.file,
    span: nodeSpan(ctx.file, node),
    bases,
    hasComputedBase,
    decorators: classDecorators,
    exported: true,
  };
  ctx.classes.push(cls);

  const block = node.namedChildren.find(c => c.type === "block");
  if (block) {
    const scope = openClassScope(ctx, node, classId, ctx.moduleId);
    walkClassBody(ctx, block, { classId, className, scope });
  }
}

interface ClassBody {
  readonly classId: string;
  readonly className: string;
  readonly scope: PythonScope;
}

function openClassScope(ctx: FileContext, classNode: SyntaxNode, ownerId: string, parentId: string): PythonScope {
  const scope = { id: scopeIdOf(ctx.file, classNode), ownerId, file: ctx.file, parentId };
  ctx.scopes.push(scope);
  const body = classNode.childForFieldName("body");
  if (body) recordBlockBindings(ctx, body, scope);
  return scope;
}

function walkClassBody(ctx: FileContext, block: SyntaxNode, body: ClassBody): void {
  const { classId } = body;
  for (let i = 0; i < block.namedChildCount; i++) {
    const child = block.namedChild(i)!;
    if (child.type === "function_definition") {
      processMethodDefinition(ctx, child, body, []);
    } else if (child.type === "decorated_definition") {
      processDecoratedClassMember(ctx, child, body);
    } else if (child.type === "expression_statement") {
      const expr = child.namedChild(0);
      if (expr?.type === "assignment") {
        processAssignment(ctx, expr, classId);
        recordClassLevelAttribute(ctx, expr, classId);
      }
    } else {
      collectNestedDecorators(ctx, child, body.scope);
    }
  }
}

function processMethodDefinition(
  ctx: FileContext,
  node: SyntaxNode,
  { classId, className, scope: classScope }: ClassBody,
  methodDecorators: PythonDecorator[],
): void {
  const nameNode = node.namedChildren.find(c => c.type === "identifier");
  if (!nameNode) return;

  const methodName = nameNode.text;
  const fullName = `${className}.${methodName}`;
  const methodId = createNodeId({ type: "Method", name: fullName, file: ctx.file });

  const isAsync = hasAsyncKeyword(node);
  const isStatic = methodDecorators.some(d => d.name === "staticmethod");
  const isClassmethod = methodDecorators.some(d => d.name === "classmethod");
  const isProperty = methodDecorators.some(d => d.name === "property");

  const parameters = extractParameters(node);
  const returnAnnotation = extractReturnAnnotation(node);
  const scope = {
    id: scopeIdOf(ctx.file, node),
    ownerId: methodId,
    file: ctx.file,
    parentId: ctx.moduleId,
    classScopeId: classScope.id,
  };

  const method: PythonMethod = {
    id: methodId,
    name: fullName,
    classId,
    className,
    methodName,
    file: ctx.file,
    span: nodeSpan(ctx.file, node),
    async: isAsync,
    static: isStatic,
    classmethod: isClassmethod,
    property: isProperty,
    parameters,
    returnAnnotation,
    scopeId: scope.id,
    returnValues: returnValuesOf(ctx, scope.id),
    decorators: methodDecorators,
  };
  ctx.methods.push(method);

  const block = node.namedChildren.find(c => c.type === "block");
  if (block) {
    collectFunctionBody(ctx, block, scope, parameters, !isStatic);
    collectInstanceAttributes(ctx, block, classId, scope.id);
  }
}

// A class-level value may be a descriptor or an enum member, so only its annotation gives a type.
function recordClassLevelAttribute(ctx: FileContext, assignment: SyntaxNode, classId: string): void {
  const target = assignment.childForFieldName("left");
  const annotation = assignment.childForFieldName("type")?.text;
  const isUntypedNone = !annotation && assignedValue(assignment)?.type === "none";
  if (target?.type !== "identifier" || isUntypedNone) return;
  ctx.instanceAttributes.push({
    classId,
    name: target.text,
    file: ctx.file,
    span: nodeSpan(ctx.file, assignment),
    annotation,
  });
}

// `self` in a nested class is that class's instance, so its bindings are not collected here.
function collectInstanceAttributes(ctx: FileContext, body: SyntaxNode, classId: string, bodyScopeId: string): void {
  walkSyntax(body, bodyScopeId, (node, scopeId) => {
    if (node.type === "class_definition") return undefined;
    if (node.type === "assignment") recordSelfAssignment(ctx, node, classId, scopeId);
    return node.type === "function_definition" ? scopeIdOf(ctx.file, node) : scopeId;
  });
}

const UNPACKING_TARGET_TYPES = new Set(["pattern_list", "tuple_pattern", "list_pattern"]);

function recordSelfAssignment(
  ctx: FileContext,
  assignment: SyntaxNode,
  classId: string,
  scopeId: string,
): void {
  const target = assignment.childForFieldName("left");
  if (!target) return;
  const recordBinding = (name: string, annotation?: string, value?: PythonExpression): void => {
    ctx.instanceAttributes.push({
      classId,
      name,
      file: ctx.file,
      span: nodeSpan(ctx.file, assignment),
      annotation,
      scopeId,
      value,
    });
  };

  if (UNPACKING_TARGET_TYPES.has(target.type)) {
    for (const name of target.namedChildren.map(getSelfAttributeName)) {
      if (name) recordBinding(name);
    }
    return;
  }
  const name = getSelfAttributeName(target);
  const annotation = assignment.childForFieldName("type")?.text;
  const value = assignedValue(assignment);
  if (!name || (!annotation && value?.type === "none")) return;
  recordBinding(name, annotation, value ? readExpression(value) : undefined);
}

function getSelfAttributeName(node: SyntaxNode): string | undefined {
  const isSelfAttribute = node.type === "attribute" && node.childForFieldName("object")?.text === "self";
  return isSelfAttribute ? node.childForFieldName("attribute")?.text : undefined;
}

function processFunctionDefinition(
  ctx: FileContext,
  node: SyntaxNode,
  ownerId: string,
  funcDecorators: PythonDecorator[],
  _parentClassId: string | undefined,
): void {
  const nameNode = node.namedChildren.find(c => c.type === "identifier");
  if (!nameNode) return;

  const funcName = nameNode.text;
  const funcId = createNodeId({ type: "Function", name: funcName, file: ctx.file });

  const isAsync = hasAsyncKeyword(node);
  const parameters = extractParameters(node);
  const returnAnnotation = extractReturnAnnotation(node);
  const scope = { id: scopeIdOf(ctx.file, node), ownerId: funcId, file: ctx.file, parentId: ctx.moduleId };

  const func: PythonFunction = {
    id: funcId,
    name: funcName,
    file: ctx.file,
    span: nodeSpan(ctx.file, node),
    async: isAsync,
    parameters,
    returnAnnotation,
    scopeId: scope.id,
    returnValues: returnValuesOf(ctx, scope.id),
    decorators: funcDecorators,
    exported: true,
  };
  ctx.functions.push(func);

  const block = node.namedChildren.find(c => c.type === "block");
  if (block) {
    collectFunctionBody(ctx, block, scope, parameters, false);
  }
}

function processDecoratedDefinition(ctx: FileContext, node: SyntaxNode, ownerId: string): void {
  const definitionNode = node.namedChildren.find(
    c => c.type === "function_definition" || c.type === "class_definition",
  );
  if (!definitionNode) return;

  const nameNode = definitionNode.namedChildren.find(c => c.type === "identifier");
  const targetName = nameNode?.text ?? "";
  const targetType = definitionNode.type === "class_definition" ? "Class" as const : "Function" as const;
  const targetId = createNodeId({ type: targetType, name: targetName, file: ctx.file });

  const extractedDecorators = recordDecorators(ctx, node, targetId, ctx.moduleId);

  if (definitionNode.type === "class_definition") {
    processClassDefinition(ctx, definitionNode, ownerId, extractedDecorators);
  } else {
    processFunctionDefinition(ctx, definitionNode, ownerId, extractedDecorators, undefined);
  }
}

function processDecoratedClassMember(
  ctx: FileContext,
  node: SyntaxNode,
  body: ClassBody,
): void {
  const definitionNode = node.namedChildren.find(c => c.type === "function_definition");
  if (!definitionNode) {
    collectNestedDecorators(ctx, node, body.scope);
    return;
  }

  const nameNode = definitionNode.namedChildren.find(c => c.type === "identifier");
  const methodName = nameNode?.text ?? "";
  const fullName = `${body.className}.${methodName}`;
  const targetId = createNodeId({ type: "Method", name: fullName, file: ctx.file });

  const extractedDecorators = recordDecorators(ctx, node, targetId, body.scope.id);
  processMethodDefinition(ctx, definitionNode, body, extractedDecorators);
}

function recordDecorators(
  ctx: FileContext,
  decoratedNode: SyntaxNode,
  targetId: string,
  scopeId: string,
): PythonDecorator[] {
  const decorators = extractDecorators(ctx, decoratedNode, targetId, scopeId);
  ctx.decorators.push(...decorators);
  return decorators;
}

function collectNestedDecorators(ctx: FileContext, root: SyntaxNode, classScope: PythonScope): void {
  const { ownerId } = classScope;
  // The parent of a class body's functions and classes is the function or module around the class.
  walkSyntax(root, { scope: classScope, parentId: ctx.moduleId }, (node, state) => {
    if (node.type === "decorated_definition") {
      ctx.nestedDecorators.push(...extractDecorators(ctx, node, ownerId, state.scope.id));
    }
    if (node.type === "class_definition") {
      return { ...state, scope: openClassScope(ctx, node, ownerId, state.parentId) };
    }
    if (node.type !== "function_definition") return state;
    const scope = { id: scopeIdOf(ctx.file, node), ownerId, file: ctx.file, parentId: state.parentId };
    openFunctionScope(ctx, scope, extractParameters(node), false);
    recordBlockBindings(ctx, node.childForFieldName("body") ?? node, scope);
    return { scope, parentId: scope.id };
  });
}

function extractDecorators(
  ctx: FileContext,
  decoratedNode: SyntaxNode,
  targetId: string,
  scopeId: string,
): PythonDecorator[] {
  const result: PythonDecorator[] = [];

  for (let i = 0; i < decoratedNode.namedChildCount; i++) {
    const child = decoratedNode.namedChild(i)!;
    if (child.type !== "decorator") continue;

    const content = child.namedChild(0);
    if (!content) continue;

    let name: string;
    let expression: string;
    const args: string[] = [];

    if (content.type === "identifier") {
      name = content.text;
      expression = content.text;
    } else if (content.type === "attribute") {
      name = content.text;
      expression = content.text;
    } else if (content.type === "call") {
      const callee = content.namedChildren.find(c => c.type === "identifier" || c.type === "attribute");
      name = callee?.text ?? content.text;
      expression = content.text;
      const argList = content.namedChildren.find(c => c.type === "argument_list");
      if (argList) {
        for (let j = 0; j < argList.namedChildCount; j++) {
          args.push(argList.namedChild(j)!.text);
        }
      }
    } else {
      name = content.text;
      expression = content.text;
    }

    const decId = createNodeId({
      type: "Decorator",
      name: `${ctx.file}:${name}`,
      file: ctx.file,
      signature: `${targetId}:${name}`,
    });

    const dec: PythonDecorator = {
      id: decId,
      name,
      expression,
      arguments: args,
      reference: readReference(content.type === "call" ? content.childForFieldName("function") ?? content : content),
      callArguments: content.type === "call" ? readArguments(content) : [],
      scopeId,
      targetId,
      file: ctx.file,
      span: nodeSpan(ctx.file, child),
    };
    result.push(dec);
  }

  return result;
}

function processAssignment(ctx: FileContext, node: SyntaxNode, ownerId: string): void {
  const targetNode = node.namedChild(0);
  if (!targetNode) return;
  if (targetNode.type === "attribute") return;

  const target = targetNode.text;

  const typeNode = node.namedChildren.find(c => c.type === "type");
  const annotation = typeNode?.namedChild(0)?.text;

  const valueChildren = node.namedChildren.filter(c => c.type !== "type" && c !== targetNode);
  const valueNode = valueChildren[0];
  const valueExpression = valueNode?.text;

  const assignId = createNodeId({
    type: "Configuration",
    name: `${ctx.file}:${target}`,
    file: ctx.file,
    signature: `${ownerId}:${target}`,
  });

  ctx.assignments.push({
    id: assignId,
    file: ctx.file,
    target,
    annotation,
    valueExpression,
    ownerId,
    span: nodeSpan(ctx.file, node),
  });

  if (ownerId === ctx.moduleId && targetNode.type === "identifier") {
    const varId = createNodeId({ type: "Configuration", name: target, file: ctx.file });
    ctx.variables.push({
      id: varId,
      name: target,
      file: ctx.file,
      span: nodeSpan(ctx.file, node),
      annotation,
      ownerId,
    });
  }
}

interface CalleeNames {
  readonly calleeName?: string | undefined;
  readonly receiverName?: string | undefined;
  readonly methodName?: string | undefined;
}

function readCalleeNames(call: SyntaxNode): CalleeNames | undefined {
  const callee = call.namedChildren.find(c => c.type === "identifier" || c.type === "attribute");
  if (!callee) return undefined;
  if (callee.type === "identifier") return { calleeName: callee.text };
  const parts = callee.text.split(".");
  const methodName = parts.pop();
  return { calleeName: callee.text, receiverName: parts.join("."), methodName };
}

function processCall(ctx: FileContext, node: SyntaxNode, scope: PythonScope): void {
  const calleeNames = readCalleeNames(node);
  if (!calleeNames) return;

  const argList = node.namedChildren.find(c => c.type === "argument_list");
  const functionNode = node.childForFieldName("function");
  const callId = createNodeId({
    type: "Function",
    name: `call:${ctx.file}:${calleeNames.calleeName ?? "unknown"}`,
    file: ctx.file,
    signature: `${scope.ownerId}:${node.startPosition.row}:${node.startPosition.column}`,
  });

  ctx.calls.push({
    id: callId,
    file: ctx.file,
    ownerId: scope.ownerId,
    expression: node.text.length > 200 ? node.text.substring(0, 200) : node.text,
    ...calleeNames,
    argumentCount: argList?.namedChildCount ?? 0,
    scopeId: scope.id,
    reference: functionNode ? readReference(functionNode) : undefined,
    arguments: readArguments(node),
    span: nodeSpan(ctx.file, node),
  });
}

function collectFunctionBody(
  ctx: FileContext,
  body: SyntaxNode,
  scope: PythonScope,
  parameters: readonly PythonParameter[],
  hasReceiver: boolean,
): void {
  openFunctionScope(ctx, scope, parameters, hasReceiver);
  collectBodyFacts(ctx, body, scope);
}

function returnValuesOf(ctx: FileContext, scopeId: string): (PythonExpression | undefined)[] {
  const returnValues = ctx.returnValues.get(scopeId) ?? [];
  ctx.returnValues.set(scopeId, returnValues);
  return returnValues;
}

// Calls, imports, bindings and returned values; a nested function belongs to the declaration around it.
function collectBodyFacts(ctx: FileContext, body: SyntaxNode, bodyScope: PythonScope): void {
  walkSyntax(body, bodyScope, (node, scope) => {
    switch (node.type) {
      case "call":
        processCall(ctx, node, scope);
        break;
      case "import_statement":
        processImportStatement(ctx, node);
        return undefined;
      case "import_from_statement":
        processImportFromStatement(ctx, node);
        return undefined;
      case "decorated_definition":
        ctx.nestedDecorators.push(...extractDecorators(ctx, node, scope.ownerId, scope.id));
        break;
      case "return_statement": {
        const value = node.namedChild(0);
        if (value) returnValuesOf(ctx, scope.id).push(readExpression(value));
        break;
      }
      case "yield":
        returnValuesOf(ctx, scope.id).push(undefined);
        break;
    }
    if (scope.id !== ctx.moduleId) recordBindings(ctx, node, scope);
    return NESTED_FUNCTION_TYPES.has(node.type) ? openNestedScope(ctx, node, scope) : scope;
  });
}

const NESTED_FUNCTION_TYPES = new Set(["function_definition", "lambda"]);

function openNestedScope(ctx: FileContext, node: SyntaxNode, parent: PythonScope): PythonScope {
  const scope = { id: scopeIdOf(ctx.file, node), ownerId: parent.ownerId, file: ctx.file, parentId: parent.id };
  openFunctionScope(ctx, scope, extractParameters(node), false);
  return scope;
}

function hasAsyncKeyword(funcNode: SyntaxNode): boolean {
  for (let i = 0; i < funcNode.childCount; i++) {
    const child = funcNode.child(i)!;
    if (child.type === "async") return true;
    if (child.type === "def") return false;
  }
  return false;
}

const SPLAT_PARAMETER_KINDS: ReadonlyMap<string, PythonParameter["kind"]> = new Map([
  ["list_splat_pattern", "star"],
  ["dictionary_splat_pattern", "double_star"],
]);

function extractParameters(funcNode: SyntaxNode): PythonParameter[] {
  const paramsNode = funcNode.childForFieldName("parameters");
  if (!paramsNode) return [];

  const result: PythonParameter[] = [];
  for (let i = 0; i < paramsNode.namedChildCount; i++) {
    const param = paramsNode.namedChild(i)!;
    switch (param.type) {
      case "identifier":
        result.push({ name: param.text, kind: "positional" });
        break;
      case "typed_parameter": {
        const nameNode = param.namedChildren.find(c => c.type === "identifier");
        const typeNode = param.namedChildren.find(c => c.type === "type");
        const splatNode = param.namedChildren.find(c => SPLAT_PARAMETER_KINDS.has(c.type));
        result.push({
          name: nameNode?.text ?? splatNode?.namedChild(0)?.text ?? param.text,
          annotation: typeNode?.namedChild(0)?.text,
          kind: SPLAT_PARAMETER_KINDS.get(splatNode?.type ?? "") ?? "positional",
        });
        break;
      }
      case "default_parameter": {
        const nameNode = param.namedChild(0);
        const valueNode = param.namedChild(1);
        result.push({
          name: nameNode?.text ?? param.text,
          defaultValue: valueNode?.text,
          defaultExpression: valueNode ? readExpression(valueNode) : undefined,
          kind: "positional",
        });
        break;
      }
      case "typed_default_parameter": {
        const nameNode = param.namedChildren.find(c => c.type === "identifier");
        const typeNode = param.namedChildren.find(c => c.type === "type");
        const children = param.namedChildren;
        const valueNode = children[children.length - 1];
        const isValueNode = valueNode && valueNode !== nameNode && valueNode !== typeNode;
        result.push({
          name: nameNode?.text ?? param.text,
          annotation: typeNode?.namedChild(0)?.text,
          defaultValue: isValueNode ? valueNode.text : undefined,
          kind: "positional",
        });
        break;
      }
      case "list_splat_pattern":
        result.push({
          name: param.namedChild(0)?.text ?? param.text,
          kind: "star",
        });
        break;
      case "dictionary_splat_pattern":
        result.push({
          name: param.namedChild(0)?.text ?? param.text,
          kind: "double_star",
        });
        break;
      case "keyword_separator":
      case "comment":
        break;
      default:
        result.push({ name: param.text, kind: "positional" });
        break;
    }
  }

  return result;
}

function extractReturnAnnotation(funcNode: SyntaxNode): string | undefined {
  const typeNode = funcNode.namedChildren.find(c => c.type === "type");
  if (!typeNode) return undefined;
  return typeNode.namedChild(0)?.text ?? typeNode.text;
}
