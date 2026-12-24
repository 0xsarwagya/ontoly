import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTypeScriptProject, clearTypeScriptProgramCache, type TypeScriptProject } from "../src/index";
import { WorkspacePackages } from "../src/workspace-packages";

const FIXTURE_TIMEOUT_MS = 60_000;
const APP_FILE = "apps/api/src/app.ts";
const SOURCES: Readonly<Record<string, string>> = {
  "packages/shared/package.json": JSON.stringify({
    name: "@acme/shared",
    exports: {
      ".": { require: { types: "./dist/cjs/index.d.ts" }, import: "./dist/esm/index.js" },
      "./utils/net": { import: "./dist/esm/utils/net.js" },
    },
  }),
  "packages/shared/src/index.ts": "export * from './utils';\nexport * from './client';",
  "packages/shared/src/utils/index.ts": "export * from './steps';",
  "packages/shared/src/utils/steps.ts": "export const isActionStep = (step: string): boolean => step === 'action';",
  "packages/shared/src/utils/net.ts": "export function isPrivateAddress(): boolean { return true; }",
  "packages/shared/src/client.ts": [
    "export class Client { static create(): Client { return new Client(); } send(): string { return ''; } }",
    "export const client = new Client();",
    "export const limits = { read: () => 1 };",
  ].join("\n"),
  "libs/legacy/package.json": JSON.stringify({ name: "@acme/legacy", main: "build/main/index.js" }),
  "libs/legacy/src/index.ts": "export function migrate(): void {}",
  "libs/other/src/client.ts": "export class Client { static create(): void {} }",
  [APP_FILE]: [
    "import { Client as SharedClient, client, isActionStep, limits } from '@acme/shared';",
    "import * as shared from '@acme/shared';",
    "import { isPrivateAddress } from '@acme/shared/utils/net';",
    "import { hidden } from '@acme/shared/utils/steps';",
    "import { migrate } from '@acme/legacy';",
    "import { parse } from 'external';",
    "export function run(): void {",
    "  isActionStep('action');",
    "  shared.isActionStep('digest');",
    "  isPrivateAddress();",
    "  hidden();",
    "  migrate();",
    "  parse();",
    "  SharedClient.create();",
    "  client.send();",
    "  client.send().trim();",
    "  limits.read();",
    "}",
  ].join("\n"),
};

describe("calls into workspace packages that are not built", () => {
  let root: string;
  let project: TypeScriptProject;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "ontoly-workspace-packages-"));

    for (const [file, contents] of Object.entries(SOURCES)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), contents, "utf8");
    }

    project = analyzeTypeScriptProject({ root });
  }, FIXTURE_TIMEOUT_MS);

  afterAll(async () => {
    clearTypeScriptProgramCache();
    await rm(root, { recursive: true });
  });

  it.each([
    ["a nested barrel", "isActionStep", "fn:packages/shared/src/utils/steps.ts:isActionStep"],
    ["a namespace import", "shared.isActionStep", "fn:packages/shared/src/utils/steps.ts:isActionStep"],
    ["an exported subpath", "isPrivateAddress", "fn:packages/shared/src/utils/net.ts:isPrivateAddress"],
    ["main without exports", "migrate", "fn:libs/legacy/src/index.ts:migrate"],
    ["a renamed class", "SharedClient.create", "method:packages/shared/src/client.ts:Client.create"],
    ["an exported instance", "client.send", "method:packages/shared/src/client.ts:Client.send"],
    ["a member without a node", "limits.read", "pkg:@acme/shared"],
    ["a subpath the package does not export", "hidden", "pkg:@acme/shared"],
    ["a third-party package", "parse", "pkg:external"],
    ["a built-in method on a returned value", "client.send().trim", undefined],
  ])("resolves a call through %s", (_case, expression, targetId) => {
    expect(project.calls.find((call) => call.file === APP_FILE && call.expression === expression)?.targetId).toBe(targetId);
  });

  it("keeps the import itself on the package", () => {
    expect(project.imports.find((item) => item.specifier === "@acme/legacy")).toMatchObject({
      targetId: "pkg:@acme/legacy",
      targetFile: "libs/legacy/src/index.ts",
    });
  });
});

describe("workspace package entries", () => {
  const findEntry = (manifests: Readonly<Record<string, object>>, specifier: string, resolvedFile?: string) =>
    new WorkspacePackages(
      ["a/src/index.ts", "a/src/forms/index.ts", "a/src/forms/date.ts", "b/index.js"],
      (path) => manifests[path] && JSON.stringify(manifests[path]),
    ).findEntry(specifier, resolvedFile);

  it("expands an export pattern", () => {
    const manifests = { "a/package.json": { name: "a", exports: { "./*": "./dist/*.js" } } };
    expect(findEntry(manifests, "a/forms/date")).toBe("a/src/forms/date.ts");
  });

  it("finds a deep import when the package has no exports", () => {
    expect(findEntry({ "a/package.json": { name: "a" } }, "a/build/forms")).toBe("a/src/forms/index.ts");
  });

  it("never enters the package root for a subpath", () => {
    const manifests = { "a/package.json": { name: "a", exports: { "./jsx": "./dist/jsx/index.js" } } };
    expect(findEntry(manifests, "a/jsx")).toBeUndefined();
  });

  it("falls back to index.js without an entry field", () => {
    expect(findEntry({ "b/package.json": { name: "b" } }, "b")).toBe("b/index.js");
  });

  it("leaves a name two packages share unresolved", () => {
    expect(findEntry({ "a/package.json": { name: "a" }, "b/package.json": { name: "a" } }, "a")).toBeUndefined();
  });

  it("prefers an installed package of the same name", () => {
    expect(findEntry({ "a/package.json": { name: "a" } }, "a", "/repo/node_modules/a/index.d.ts")).toBeUndefined();
  });
});
