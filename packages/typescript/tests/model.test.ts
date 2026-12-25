import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  analyzeTypeScriptProject,
  type TypeScriptProject,
  clearTypeScriptProgramCache,
  deserializeTypeScriptProject,
  serializeTypeScriptProject,
  sourceLanguageForPath,
  validateTypeScriptSemanticModel,
} from "../src/index";

describe("typescript semantic model", () => {
  it("captures language semantics without framework graph concepts", async () => {
    const root = await createFixture();
    const project = analyzeTypeScriptProject({
      root,
      files: ["src/types.ts", "src/service.ts"],
    });

    expect(project.files.map((file) => file.file)).toEqual(["src/service.ts", "src/types.ts"]);
    expect(project.classes.map((item) => item.name)).toContain("UserService");
    expect(project.interfaces.map((item) => item.name)).toContain("Loadable");
    expect(project.functions.map((item) => item.name)).toContain("helper");
    expect(project.methods.map((item) => item.name)).toContain("UserService.load");
    expect(project.imports[0]).toMatchObject({
      specifier: "@src/types",
      targetFile: "src/types.ts",
    });
    expect(project.decorators.map((decorator) => decorator.name)).toContain("Trace");
    expect(project.calls.map((call) => call.calleeName)).toContain("helper");
    expect(project.types.map((type) => type.name)).toContain("User");
    expect(project.symbols.map((symbol) => symbol.kind)).not.toContain("Route");
  });

  it("serializes, deserializes, and validates deterministically", async () => {
    const root = await createFixture();
    const project = analyzeTypeScriptProject({
      root,
      files: ["src/types.ts", "src/service.ts"],
    });
    const serialized = serializeTypeScriptProject(project);
    const roundTrip = deserializeTypeScriptProject(serialized);

    expect(roundTrip.metadata.deterministicHash).toBe(project.metadata.deterministicHash);
    expect(validateTypeScriptSemanticModel(roundTrip).ok).toBe(true);
  });

  it("resolves method calls with TypeScript symbols", async () => {
    const root = await createCallResolutionFixture();
    const project = analyzeTypeScriptProject({
      root,
      files: ["src/base.ts", "src/repository.ts", "src/service.ts"],
    });
    const callsByExpression = new Map(project.calls.map((call) => [call.expression, call.targetId]));

    expect(callsByExpression.get("this.validate")).toBe("method:src/service.ts:UserService.validate");
    expect(callsByExpression.get("this.repository.save")).toBe("method:src/repository.ts:UserRepository.save");
    expect(callsByExpression.get("super.audit")).toBe("method:src/base.ts:BaseWorkflow.audit");
    expect(callsByExpression.get("this.finalize")).toBe("method:src/service.ts:UserService.finalize");
    expect(callsByExpression.get("this.repository.find")).toBe("method:src/repository.ts:UserRepository.find");
  });

  it("ignores generated artifact and dev-server directories during automatic discovery", async () => {
    const root = await createFixture();
    await mkdir(join(root, ".artifacts", "prototype"), { recursive: true });
    await writeFile(join(root, ".artifacts", "prototype", "Generated.ts"), "export const generated = true;\n", "utf8");
    await mkdir(join(root, "downloads", "chat-1"), { recursive: true });
    await writeFile(join(root, "downloads", "chat-1", "App.tsx"), "export const downloaded = true;\n", "utf8");
    await mkdir(join(root, ".next", "server"), { recursive: true });
    await writeFile(join(root, ".next", "server", "page.tsx"), "export const generatedPage = true;\n", "utf8");

    const project = analyzeTypeScriptProject({ root });

    expect(project.files.map((file) => file.file)).toEqual(["src/service.ts", "src/types.ts"]);
  });

  it("reuses the incremental builder while observing changed source", async () => {
    clearTypeScriptProgramCache();
    const root = await createFixture();
    const files = ["src/types.ts", "src/service.ts"];
    const first = analyzeTypeScriptProject({ root, files });

    await writeFile(
      join(root, "src", "service.ts"),
      "export class UpdatedService { status(): string { return 'ready'; } }\n",
      "utf8",
    );
    const second = analyzeTypeScriptProject({ root, files });

    expect(first.classes.map((item) => item.name)).toContain("UserService");
    expect(second.classes.map((item) => item.name)).toContain("UpdatedService");
    expect(second.classes.map((item) => item.name)).not.toContain("UserService");
    clearTypeScriptProgramCache();
  });

  it("analyzes JavaScript, JSX, ESM, and CommonJS as one semantic project", async () => {
    const root = await createJavaScriptFixture();
    const project = analyzeTypeScriptProject({ root });
    const calls = new Map(project.calls.map((call) => [`${call.ownerId}:${call.expression}`, call.targetId]));

    expect(project.files.map((file) => file.file)).toEqual([
      "src/app.jsx",
      "src/consumer.cjs",
      "src/facade.cjs",
      "src/formatter.cjs",
      "src/math.js",
      "src/service.mjs",
    ]);
    expect(project.functions.map((item) => item.name)).toEqual(expect.arrayContaining([
      "App",
      "average",
      "consume",
      "format",
      "loadFormatter",
      "parse",
      "summarize",
    ]));
    expect(project.imports.map((item) => [item.file, item.specifier])).toEqual(expect.arrayContaining([
      ["src/app.jsx", "./service.mjs"],
      ["src/app.jsx", "./formatter.cjs"],
      ["src/consumer.cjs", "./facade"],
      ["src/facade.cjs", "./math"],
      ["src/service.mjs", "./formatter.cjs"],
      ["src/service.mjs", "@lib/math.js"],
    ]));
    expect(project.exports.map((item) => [item.file, item.name, item.targetId])).toEqual(expect.arrayContaining([
      ["src/math.js", "default", "fn:src/math.js:average"],
      ["src/facade.cjs", "default", "fn:src/math.js:average"],
      ["src/formatter.cjs", "format", "fn:src/formatter.cjs:format"],
      ["src/formatter.cjs", "parse", "fn:src/formatter.cjs:parse"],
    ]));
    expect(calls.get("fn:src/service.mjs:summarize:average")).toBe("fn:src/math.js:average");
    expect(calls.get("fn:src/service.mjs:summarize:format")).toBe("fn:src/formatter.cjs:format");
    expect(calls.get("fn:src/formatter.cjs:parse:format")).toBe("fn:src/formatter.cjs:format");
    expect(calls.get("fn:src/consumer.cjs:consume:calculate")).toBe("fn:src/math.js:average");
    expect(sourceLanguageForPath("src/app.jsx")).toBe("javascript");
    expect(sourceLanguageForPath("src/service.ts")).toBe("typescript");
    expect(validateTypeScriptSemanticModel(project).ok).toBe(true);
  });

  it("allows callers to explicitly exclude JavaScript sources", async () => {
    const root = await createJavaScriptFixture();
    const project = analyzeTypeScriptProject({
      root,
      compilerOptions: { allowJs: false },
    });

    expect(project.files).toEqual([]);
  });

  it("resolves JavaScript class and instance method calls with compiler symbols", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-javascript-methods-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "src", "calculator.js"),
      [
        "module.exports = class Calculator {",
        "  summarize(values) { return this.average(values); }",
        "  average(values) { return values.length; }",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const project = analyzeTypeScriptProject({ root });
    const call = project.calls.find((item) => item.expression === "this.average");

    expect(call?.ownerId).toBe("method:src/calculator.js:Calculator.summarize");
    expect(call?.targetId).toBe("method:src/calculator.js:Calculator.average");
  });
});

describe("typescript call owners", () => {
  let project: TypeScriptProject;

  beforeAll(async () => {
    project = analyzeTypeScriptProject({ root: await createCallbackFixture(), files: ["src/checkout.ts"] });
  });

  const findCallTarget = (ownerId: string, expression: string) =>
    project.calls.find((call) => call.ownerId === ownerId && call.expression === expression)?.targetId;

  it("attributes calls inside an arrow callback to the enclosing method", () => {
    expect(findCallTarget("method:src/checkout.ts:Checkout.schedule", "this.flush")).toBe("method:src/checkout.ts:Checkout.flush");
  });

  it("attributes calls inside a map callback to the enclosing method", () => {
    expect(findCallTarget("method:src/checkout.ts:Checkout.settle", "this.ledger.record")).toBe("method:src/checkout.ts:Ledger.record");
  });

  it("attributes constructor calls to the class", () => {
    expect(findCallTarget("class:src/checkout.ts:Checkout", "this.ledger.open")).toBe("method:src/checkout.ts:Ledger.open");
  });

  it("attributes getter calls to the class", () => {
    expect(findCallTarget("class:src/checkout.ts:Checkout", "this.count")).toBe("method:src/checkout.ts:Checkout.count");
  });

  it("keeps a declared function's calls out of the module", () => {
    const owners = project.calls.filter((call) => call.expression === "register").map((call) => call.ownerId).sort();

    expect(owners).toEqual(["fn:src/checkout.ts:registerDefault", "method:src/checkout.ts:Checkout.schedule"]);
  });
});

describe("typescript call sites", () => {
  it("counts calls into repository code on the module, leaving built-ins, globals and injected callables out", async () => {
    const project = analyzeTypeScriptProject({ root: await createCallSiteFixture(), files: ["src/orders.ts"] });
    const moduleSymbol = project.symbols.find((symbol) => symbol.kind === "Module" && symbol.file === "src/orders.ts");

    expect(moduleSymbol?.metadata?.callSites).toEqual({
      candidates: 3,
      resolved: 2,
      unresolved: [{ line: 19, callee: "this.notifier.send" }],
    });
  });

  it("counts a call that stops at a workspace package as unresolved, and lists unknown receivers as possible", async () => {
    const project = analyzeTypeScriptProject({
      root: await createWorkspaceFixture(),
      files: ["apps/api/src/cancel.ts", "libs/steps/src/digest.ts"],
    });
    const moduleSymbol = project.symbols.find((symbol) => symbol.kind === "Module" && symbol.file === "apps/api/src/cancel.ts");

    expect(moduleSymbol?.metadata?.callSites).toEqual({
      candidates: 1,
      resolved: 0,
      unresolved: [{ line: 5, callee: "isActionStep" }],
      possible: [
        { line: 6, callee: "context.isActionStep" },
        { line: 9, callee: "aliased.isActionStep" },
        { line: 14, callee: "this.vendor.isActionStep" },
        { line: 15, callee: "context.vendor.isActionStep" },
        { line: 16, callee: "vendor.isActionStep" },
      ],
    });
  });
});

describe("typescript type packages", () => {
  it("come from the project, not from the folder Ontoly runs in", async () => {
    const root = await mkdtemp(join(tmpdir(), "ontoly-type-packages-"));
    await mkdir(join(root, "node_modules/@types/courier"), { recursive: true });
    await writeFile(join(root, "node_modules/@types/courier/index.d.ts"), "declare function ship(parcel: string): void;\n");
    await writeFile(join(root, "depot.ts"), "export class Depot { ship(): void {} }\n");
    await writeFile(join(root, "order.js"), "ship('parcel');\n");
    const project = analyzeTypeScriptProject({ root, files: ["depot.ts", "order.js"] });
    const order = project.symbols.find((symbol) => symbol.kind === "Module" && symbol.file === "order.js");

    expect(order?.metadata?.callSites).toBeUndefined();
  });
});

describe("typescript call receivers", () => {
  let project: TypeScriptProject;

  beforeAll(async () => {
    project = analyzeTypeScriptProject({ root: await createReceiverFixture(), files: ["src/billing.ts"] });
  });

  const findCallTarget = (ownerId: string, expression: string) =>
    project.calls.find((call) => call.ownerId === ownerId && call.expression === expression)?.targetId;

  it("resolves a call on a typed parameter inside a callback", () => {
    expect(findCallTarget("fn:src/billing.ts:registerRoutes", "ledger.record")).toBe("method:src/billing.ts:Ledger.record");
  });

  it("resolves a call on a typed local", () => {
    expect(findCallTarget("method:src/billing.ts:Billing.close", "ledger.close")).toBe("method:src/billing.ts:Ledger.close");
  });

  it("resolves a call on an injected constructor parameter", () => {
    expect(findCallTarget("class:src/billing.ts:Billing", "ledger.open")).toBe("method:src/billing.ts:Ledger.open");
  });

  it("attributes decorator argument calls to the decorated method", () => {
    expect(findCallTarget("method:src/billing.ts:Billing.refund", "Billing.isAllowed")).toBe("method:src/billing.ts:Billing.isAllowed");
  });

  it("keeps a this call off a module function with the same name", () => {
    expect(findCallTarget("method:src/billing.ts:Billing.refund", "this.settle")).toBe("method:src/billing.ts:Billing.settle");
  });
});

describe("typescript barrel re-exports", () => {
  let project: TypeScriptProject;

  beforeAll(async () => {
    project = analyzeTypeScriptProject({
      root: await createBarrelFixture(),
      files: ["src/auth.ts", "src/format.ts", "src/other.ts", "src/utils/index.ts", "src/lib.ts", "src/mixed.ts", "src/facade.ts", "src/app.ts"],
    });
  });

  const findCallTarget = (expression: string) =>
    project.calls.find((call) => call.ownerId === "fn:src/app.ts:handle" && call.expression === expression)?.targetId;

  it("resolves a call through a named re-export to the declaration", () => {
    expect(findCallTarget("displayName")).toBe("fn:src/format.ts:formatName");
  });

  it("resolves a call through export * to the declaration", () => {
    expect(findCallTarget("parseAuthHeader")).toBe("fn:src/auth.ts:parseAuthHeader");
  });

  it("follows a two-hop re-export chain", () => {
    expect(findCallTarget("parseViaLib")).toBe("fn:src/auth.ts:parseAuthHeader");
  });

  it("follows an imported name that a module exports again", () => {
    expect(findCallTarget("formatName")).toBe("fn:src/format.ts:formatName");
  });

  it("keeps an ambiguous export * name on the barrel module", () => {
    expect(findCallTarget("shared")).toBe("mod:src/mixed.ts");
  });
});

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-model-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: {
          "@src/*": ["src/*"],
        },
        experimentalDecorators: true,
      },
    }),
    "utf8",
  );
  await writeFile(
    join(root, "src", "types.ts"),
    [
      "export interface User { id: string }",
      "export interface Loadable<T> { load(): T }",
      "export function helper(): User { return { id: '1' }; }",
      "export function Trace(): MethodDecorator { return () => undefined; }",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "service.ts"),
    [
      "import { Trace, helper, type Loadable, type User } from '@src/types';",
      "",
      "export class UserService implements Loadable<User> {",
      "  @Trace()",
      "  load(): User {",
      "    return helper();",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  return root;
}

async function createCallResolutionFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-calls-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "src", "base.ts"),
    [
      "export class BaseWorkflow {",
      "  protected audit(): string {",
      "    return 'audit';",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "repository.ts"),
    [
      "export class UserRepository {",
      "  save(): string { return 'saved'; }",
      "  find(): string { return 'found'; }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "service.ts"),
    [
      "import { BaseWorkflow } from './base';",
      "import { UserRepository } from './repository';",
      "",
      "export class UserService extends BaseWorkflow {",
      "  constructor(private readonly repository: UserRepository) {",
      "    super();",
      "  }",
      "",
      "  async update(): Promise<string> {",
      "    await this.validate();",
      "    return this.repository.save();",
      "  }",
      "",
      "  protected validate(): string {",
      "    super.audit();",
      "    return this.finalize();",
      "  }",
      "",
      "  private finalize(): string {",
      "    return this.repository.find();",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  return root;
}

async function createCallbackFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-callbacks-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "src", "checkout.ts"),
    [
      "export class Ledger {",
      "  open(): void {}",
      "  record(id: string): string { return id; }",
      "}",
      "",
      "function register(step: { run: () => Promise<void> }): void { void step; }",
      "",
      "export const registerDefault = () => register({ run: async () => undefined });",
      "",
      "export class Checkout {",
      "  private readonly ledger = new Ledger();",
      "",
      "  constructor() {",
      "    this.ledger.open();",
      "  }",
      "",
      "  get total(): number {",
      "    return this.count();",
      "  }",
      "",
      "  count(): number { return 0; }",
      "",
      "  async settle(ids: string[]): Promise<void> {",
      "    await Promise.all(ids.map((id) => this.ledger.record(id)));",
      "  }",
      "",
      "  schedule(): void {",
      "    register({ run: async () => this.flush() });",
      "  }",
      "",
      "  flush(): void {}",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  return root;
}

async function createJavaScriptFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-javascript-model-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "jsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: {
          "@lib/*": ["src/*"],
        },
      },
    }),
    "utf8",
  );
  await writeFile(
    join(root, "src", "math.js"),
    [
      "function average(values) {",
      "  return values.reduce((total, value) => total + value, 0) / values.length;",
      "}",
      "module.exports = average;",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "formatter.cjs"),
    [
      "function format(value) { return String(value); }",
      "exports.format = format;",
      "module.exports.parse = (value) => format(Number(value));",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "facade.cjs"),
    "module.exports = require('./math');\n",
    "utf8",
  );
  await writeFile(
    join(root, "src", "consumer.cjs"),
    [
      "const calculate = require('./facade');",
      "function consume(values) { return calculate(values); }",
      "exports.consume = consume;",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "service.mjs"),
    [
      "import average from '@lib/math.js';",
      "import { format } from './formatter.cjs';",
      "export function summarize(values) {",
      "  return format(average(values));",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(root, "src", "app.jsx"),
    [
      "import { summarize } from './service.mjs';",
      "export const App = () => <output>{summarize([1, 2, 3])}</output>;",
      "export const loadFormatter = () => import('./formatter.cjs');",
      "",
    ].join("\n"),
    "utf8",
  );

  return root;
}

async function createCallSiteFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-call-sites-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "src", "orders.ts"),
    [
      "export class Store {",
      "  save(): void {}",
      "}",
      "",
      "interface Notifier {",
      "  send(): void;",
      "}",
      "",
      "function audit(): void {}",
      "",
      "export class Orders {",
      "  private readonly items: string[] = [];",
      "",
      "  constructor(private readonly store: Store, private readonly notifier: Notifier, private readonly clock: () => number) {}",
      "",
      "  place(): void {",
      "    this.store.save();",
      "    audit();",
      "    this.notifier.send();",
      "    this.items.push(\"order\");",
      "    console.log(\"placed\");",
      "    this.clock();",
      "  }",
      "}",
    ].join("\n"),
  );
  return root;
}

async function createWorkspaceFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-workspace-"));
  await mkdir(join(root, "apps", "api", "src"), { recursive: true });
  await mkdir(join(root, "libs", "steps", "src"), { recursive: true });
  await writeFile(join(root, "libs", "steps", "package.json"), JSON.stringify({ name: "@shop/steps", dependencies: { vendor: "1.0.0" } }));
  await writeFile(join(root, "libs", "steps", "src", "digest.ts"), "export function isActionStep(step: string): boolean { return step === \"action\"; }\n");
  await writeFile(
    join(root, "apps", "api", "src", "cancel.ts"),
    [
      "import { isActionStep } from \"@shop/steps\";",
      "import * as vendor from \"vendor\"; import * as aliased from \"$lib/steps\";",
      "",
      "export function cancel(context: any): void {",
      "  isActionStep(\"action\");",
      "  context.isActionStep(\"action\");",
      "  vendor.isActionStep(\"action\");",
      "  context.undeclared();",
      "  aliased.isActionStep(\"action\");",
      "}",
      "",
      "export class Canceller {",
      "  constructor(private readonly vendor: any) {}",
      "  run(): void { this.vendor.isActionStep(\"action\"); }",
      "  runAll(context: any): void { context.vendor.isActionStep(\"action\"); }",
      "  runWith(vendor: any): void { vendor.isActionStep(\"action\"); }",
      "}",
    ].join("\n"),
  );
  return root;
}

async function createReceiverFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-receivers-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "src", "billing.ts"),
    [
      "export class Ledger {",
      "  open(): void {}",
      "  record(id: string): string { return id; }",
      "  close(): void {}",
      "}",
      "",
      "export function createLedger(): Ledger { return new Ledger(); }",
      "",
      "function Guard(check: (id: string) => boolean): MethodDecorator { void check; return () => undefined; }",
      "",
      "function route(handler: (id: string) => string): void { void handler; }",
      "",
      "function settle(id: string): string { return id; }",
      "",
      "export function registerRoutes(ledger: Ledger): void {",
      "  route((id) => ledger.record(id));",
      "}",
      "",
      "export class Billing {",
      "  constructor(private readonly ledger: Ledger) {",
      "    ledger.open();",
      "  }",
      "",
      "  static isAllowed(id: string): boolean { return id.length > 0; }",
      "",
      "  close(): void {",
      "    const ledger = createLedger();",
      "    ledger.close();",
      "  }",
      "",
      "  @Guard((id) => Billing.isAllowed(id))",
      "  refund(id: string): string {",
      "    return this.settle(id);",
      "  }",
      "",
      "  private settle(id: string): string { return settle(id); }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  return root;
}

async function createBarrelFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-typescript-barrels-"));
  await mkdir(join(root, "src", "utils"), { recursive: true });
  const files: Record<string, readonly string[]> = {
    "auth.ts": ["export function parseAuthHeader(header: string): string { return header; }"],
    "format.ts": ["export function formatName(name: string): string { return name; }", "export function shared(): void {}"],
    "other.ts": ["export function shared(): void {}"],
    "utils/index.ts": ["export * from \"../auth\";", "export { formatName as displayName } from \"../format\";"],
    "lib.ts": ["export * from \"./utils\";"],
    "mixed.ts": ["export * from \"./format\";", "export * from \"./other\";"],
    "facade.ts": ["import { formatName } from \"./format\";", "export { formatName };"],
    "app.ts": [
      "import { displayName, parseAuthHeader } from \"./utils\";",
      "import { parseAuthHeader as parseViaLib } from \"./lib\";",
      "import { shared } from \"./mixed\";",
      "import { formatName } from \"./facade\";",
      "",
      "export function handle(header: string): void {",
      "  displayName(header);",
      "  parseAuthHeader(header);",
      "  parseViaLib(header);",
      "  shared();",
      "  formatName(header);",
      "}",
    ],
  };

  for (const [file, lines] of Object.entries(files)) {
    await writeFile(join(root, "src", file), [...lines, ""].join("\n"), "utf8");
  }

  return root;
}
