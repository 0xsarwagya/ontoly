import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  analyzeTypeScriptProject,
  clearTypeScriptProgramCache,
  createInMemoryCompilerHost,
  type TypeScriptProject,
} from "../src/index";
import { isWorkspaceMember } from "../src/workspace-members";
import { WorkspacePackages } from "../src/workspace-packages";

vi.mock("../src/workspace-members", { spy: true });

const FIXTURE_TIMEOUT_MS = 60_000;
const APP_FILE = "apps/api/src/app.ts";
const SOURCES: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({ name: "acme", workspaces: ["packages/*", "libs/*"] }),
  "packages/shared/package.json": JSON.stringify({
    name: "@acme/shared",
    exports: {
      ".": { require: { types: "./dist/cjs/index.d.ts" }, import: "./dist/esm/index.js" },
      "./utils/net": { import: "./dist/esm/utils/net.js" },
    },
  }),
  "packages/shared/src/index.ts": "export * from './utils';\nexport * from './client';\nfunction formatStep(): void {}\nformatStep();",
  "packages/shared/src/utils/index.ts": "export * from './steps';",
  "packages/shared/src/utils/steps.ts": "export const isActionStep = (step: string): boolean => step === 'action';\nexport function formatStep(): void {}",
  "packages/shared/src/utils/net.ts": "export function isPrivateAddress(): boolean { return true; }",
  "packages/shared/src/client.ts": [
    "export class Client { static create(): Client { return new Client(); } send(): string { return ''; } }",
    "export const client = new Client();",
    "export const limits = { read: () => 1 };",
  ].join("\n"),
  "packages/storage/package.json": JSON.stringify({
    name: "@acme/storage",
    exports: { browser: "./dist/browser.js", default: "./dist/node.js" },
  }),
  "packages/storage/src/browser.ts": "export function save(): void {}",
  "packages/storage/src/node.ts": "export function save(): void {}",
  "libs/legacy/package.json": JSON.stringify({ name: "@acme/legacy", main: "build/main/index.js" }),
  "libs/legacy/src/index.ts": "export function migrate(): void {}",
  "libs/other/src/client.ts": "export class Client { static create(): void {} }",
  [APP_FILE]: [
    "import { Client as SharedClient, client, formatStep, isActionStep, limits } from '@acme/shared';",
    "import * as shared from '@acme/shared';",
    "import { isPrivateAddress } from '@acme/shared/utils/net';",
    "import { hidden } from '@acme/shared/utils/steps';",
    "import { migrate } from '@acme/legacy';",
    "import { save } from '@acme/storage';",
    "import { parse } from 'external';",
    "export function run(): void {",
    "  isActionStep('action');",
    "  shared.isActionStep('digest');",
    "  formatStep();",
    "  isPrivateAddress();",
    "  hidden();",
    "  migrate();",
    "  save();",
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
    ["a re-export a private function shares its name with", "formatStep", "fn:packages/shared/src/utils/steps.ts:formatStep"],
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

  it("counts only calls that stop at a workspace package as unresolved", () => {
    const appModule = project.symbols.find((symbol) => symbol.kind === "Module" && symbol.file === APP_FILE);

    expect(appModule?.metadata?.callSites).toMatchObject({ unresolved: [{ callee: "save" }] });
  });

  it("keeps the import itself on the package", () => {
    expect(project.imports.find((item) => item.specifier === "@acme/legacy")).toMatchObject({
      targetId: "pkg:@acme/legacy",
      targetFile: "libs/legacy/src/index.ts",
    });
  });
});

const ROOT_MANIFEST = { workspaces: ["packages/*"] };
const IMPORTER = "packages/app/src/app.ts";

type Manifests = Readonly<Record<string, object | string>>;

function createWorkspacePackages(sources: readonly string[], manifests: Manifests): WorkspacePackages {
  return new WorkspacePackages([IMPORTER, ...sources], (path) => {
    const manifest = manifests[path];
    return typeof manifest === "object" ? JSON.stringify(manifest) : manifest;
  });
}

describe("workspace package entries", () => {
  const findEntry = (sources: readonly string[], manifest: object, specifier: string): string | undefined =>
    createWorkspacePackages(
      sources.map((source) => `packages/ui/${source}`),
      { "package.json": ROOT_MANIFEST, "packages/ui/package.json": { name: "ui", ...manifest } },
    ).findEntry(specifier, IMPORTER)?.slice("packages/ui/".length);

  it.each([
    ["an export pattern", ["src/forms/date.ts"], { exports: { "./*": "./dist/*.js" } }, "ui/forms/date", "src/forms/date.ts"],
    ["a deep import without exports", ["src/forms/index.ts"], {}, "ui/build/forms", "src/forms/index.ts"],
    ["a deep import of a module format", ["src/mail/tls.ts"], {}, "ui/build/main/mail/tls", "src/mail/tls.ts"],
    ["index.js without an entry field", ["index.js"], {}, "ui", "index.js"],
    ["a module format directory", ["src/index.ts"], { main: "build/main/index.js" }, "ui", "src/index.ts"],
    [
      "the source its conditions share",
      ["src/index.ts", "src/types/index.ts"],
      { exports: { types: "./dist/types/index.d.ts", default: "./dist/index.js" } },
      "ui",
      "src/index.ts",
    ],
    [
      "the source condition before a guess",
      ["src/index.ts", "src/main.ts"],
      { exports: { ".": { types: "./dist/index.d.ts", source: "./src/main.ts", default: "./dist/index.js" } } },
      "ui",
      "src/main.ts",
    ],
    [
      "the longest matching export pattern",
      ["src/plain/a.server.ts", "src/server/a.ts"],
      { exports: { "./*": "./dist/plain/*.js", "./*.server": "./dist/server/*.js" } },
      "ui/a.server",
      "src/server/a.ts",
    ],
    [
      "a source condition beside a branch for the same file",
      ["src/index.ts"],
      { exports: { import: { source: "./src/index.ts", default: "./dist/bundle.js" }, default: "./dist/index.js" } },
      "ui",
      "src/index.ts",
    ],
    [
      "the files a source condition holds",
      ["src/index.ts", "src/real.ts"],
      { exports: { source: { types: "./src/real.ts", default: "./src/real.ts" }, default: "./dist/index.js" } },
      "ui",
      "src/real.ts",
    ],
    [
      "a source condition beside a declaration file without a source",
      ["src/index.ts", "src/real.ts"],
      { exports: { source: { types: "./types/x.d.ts", default: "./src/real.ts" }, default: "./dist/index.js" } },
      "ui",
      "src/real.ts",
    ],
    [
      "the list a source condition holds",
      ["src/index.ts", "src/real.ts"],
      { exports: { source: ["./src/real.ts"], default: "./dist/index.js" } },
      "ui",
      "src/real.ts",
    ],
    ["a source named like a bundle", ["src/a.ts", "src/a.min.ts"], { exports: { "./*": "./dist/*.js" } }, "ui/a.min", "src/a.min.ts"],
    ["bundles named after their format", ["src/index.ts"], { main: "dist/index.cjs.js", module: "dist/index.esm.js" }, "ui", "src/index.ts"],
    ["a UMD bundle", ["src/index.ts"], { main: "dist/index.umd.cjs", types: "dist/index.d.ts" }, "ui", "src/index.ts"],
    [
      "a minified bundle",
      ["src/index.ts"],
      { exports: { browser: "./dist/index.umd.min.js", default: "./dist/index.js" } },
      "ui",
      "src/index.ts",
    ],
    [
      "an output directory per format",
      ["src/index.ts"],
      { main: "dist-cjs/index.js", module: "dist-es/index.js", types: "dist-types/index.d.ts" },
      "ui",
      "src/index.ts",
    ],
  ])("finds %s", (_case, sources, manifest, specifier, entry) => {
    expect(findEntry(sources, manifest, specifier)).toBe(entry);
  });

  it.each([
    ["a file of the same name elsewhere", ["src/utils.ts"], { exports: { "./server": "./dist/server/utils.js" } }, "ui/server"],
    ["the index for a generated entry", ["src/index.ts"], { exports: "./generated/client/index.js" }, "ui"],
    ["a file outside the exported directory", ["src/button.ts"], { exports: { "./icons/*": "./dist/icons/*.js" } }, "ui/icons/button"],
    ["the package root for a subpath", ["src/index.ts"], { exports: { "./types": "./dist/types/index.js" } }, "ui/types"],
    ["a file outside the directory a deep import names", ["src/date.ts"], {}, "ui/types/date"],
    ["an excluded subpath", ["src/internal/a.ts"], { exports: { "./*": "./dist/*.js", "./internal/*": null } }, "ui/internal/a"],
    [
      "one of several conditions that disagree",
      ["src/browser.ts", "src/native.ts", "src/node.ts"],
      { exports: { browser: "./dist/browser.js", "react-native": "./dist/native.js", default: "./dist/node.js" } },
      "ui",
    ],
    [
      "a condition when another has no source",
      ["src/browser.ts"],
      { exports: { browser: "./dist/browser.js", default: "./dist/node.js" } },
      "ui",
    ],
    [
      "the source of one branch when another disagrees",
      ["src/native.ts", "src/node.ts"],
      { exports: { "react-native": { source: "./src/native.ts", default: "./dist/native.js" }, default: "./dist/node.js" } },
      "ui",
    ],
    [
      "source conditions that name different files",
      ["src/browser.ts", "src/node.ts"],
      { exports: { source: { browser: "./src/browser.ts", default: "./src/node.ts" }, default: "./dist/node.js" } },
      "ui",
    ],
    [
      "a source condition when another names a missing file",
      ["src/index.ts", "src/real.ts"],
      { exports: { source: { browser: "./src/gone.ts", default: "./src/real.ts" }, default: "./dist/index.js" } },
      "ui",
    ],
    [
      "the plain source when one bundle has its own",
      ["src/index.ts", "src/index.esm.ts"],
      { main: "dist/index.cjs.js", module: "dist/index.esm.js" },
      "ui",
    ],
    [
      "a file for one platform",
      ["src/index.ts"],
      { exports: { browser: "./dist/index.browser.js", default: "./dist/index.js" } },
      "ui",
    ],
  ])("never enters %s", (_case, sources, manifest, specifier) => {
    expect(findEntry(sources, manifest, specifier)).toBeUndefined();
  });
});

describe("workspace members", () => {
  const findEntry = (directory: string, name: string, manifests: Manifests, resolvedFile?: string): string | undefined =>
    createWorkspacePackages([`${directory}/index.ts`], {
      [`${directory}/package.json`]: { name, version: "2.1.0" },
      ...manifests,
    }).findEntry(name, IMPORTER, resolvedFile);

  it.each<readonly [string, Manifests]>([
    ["package.json workspaces", { "package.json": ROOT_MANIFEST }],
    ["the packages of a workspaces object", { "package.json": { workspaces: { packages: ["packages/**"] } } }],
    ["pnpm-workspace.yaml", { "package.json": {}, "pnpm-workspace.yaml": "packages:\n  # all\n  - 'packages/*' # here\ncatalog:\n  - x\n" }],
    ["an inline pnpm-workspace.yaml list", { "package.json": {}, "pnpm-workspace.yaml": 'packages: ["packages/{ui,app}"]\n' }],
    ["a workspace: dependency", { "package.json": ROOT_MANIFEST, "packages/app/package.json": { dependencies: { ui: "workspace:^" } } }],
    ["a quoted pnpm key", { "package.json": {}, "pnpm-workspace.yaml": "\"packages\":\n  - 'packages/*'\n" }],
    ["pnpm-workspace.yaml without a root package.json", { "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n" }],
    ["globs inside braces", { "package.json": { workspaces: ["{apps/*,packages/u*}"] } }],
    ["a version range it satisfies", { "package.json": ROOT_MANIFEST, "packages/app/package.json": { dependencies: { ui: "^2.0.0" } } }],
  ])("come from %s", (_case, manifests) => {
    expect(findEntry("packages/ui", "ui", manifests)).toBe("packages/ui/index.ts");
  });

  it.each<readonly [string, string, string, Manifests]>([
    ["a package outside a workspace", "tools/ui", "ui", { "package.json": {} }],
    ["a package no pattern lists", "test/fixtures/express", "express", { "package.json": ROOT_MANIFEST }],
    ["a manifest nested in a member", "packages/app/src/config", "config", { "package.json": ROOT_MANIFEST }],
    ["an excluded package", "packages/ui", "ui", { "package.json": { workspaces: ["packages/*", "!packages/ui"] } }],
    ["a Node builtin", "packages/path", "path", { "package.json": ROOT_MANIFEST }],
    [
      "a declared third-party dependency",
      "packages/express",
      "express",
      { "package.json": ROOT_MANIFEST, "packages/app/package.json": { dependencies: { express: "^4.18.0" } } },
    ],
    ["an excluded directory itself", "packages/a/test", "express", { "package.json": { workspaces: ["packages/**", "!**/test/**"] } }],
    ["an exclusion it cannot read", "packages/ui", "ui", { "package.json": { workspaces: ["packages/*", "!packages/@(ui|x)"] } }],
    ["an exclusion with a quoted #", "packages/old #1", "ui", { "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - '!packages/old #1' # old\n" }],
    ["an exclusion with nested braces", "packages/ui", "ui", { "package.json": { workspaces: ["packages/*", "!packages/{ui,{a,b}}"] } }],
    ["a name two members share", "packages/ui", "ui", { "package.json": ROOT_MANIFEST, "packages/app/package.json": { name: "ui" } }],
  ])("never include %s", (_case, directory, name, manifests) => {
    expect(findEntry(directory, name, manifests)).toBeUndefined();
  });

  it.each<readonly [string, Manifests]>([
    ["pnpm.overrides", { "package.json": { ...ROOT_MANIFEST, pnpm: { overrides: { ui: "file:./vendor/ui" } } } }],
    ["overrides", { "package.json": { ...ROOT_MANIFEST, overrides: { ui: "npm:fork@1.0.0" } } }],
    ["overrides below a parent", { "package.json": { ...ROOT_MANIFEST, overrides: { app: { ui: "1.0.0" } } } }],
    ["overrides with their own child", { "package.json": { ...ROOT_MANIFEST, overrides: { ui: { ".": "1.0.0", x: "1.0.0" } } } }],
    ["resolutions", { "package.json": { ...ROOT_MANIFEST, resolutions: { "**/ui": "1.0.0" } } }],
    ["an override of one version", { "package.json": { ...ROOT_MANIFEST, pnpm: { overrides: { "app@2>ui@>=2.0.0": "1.0.0" } } } }],
    ["pnpm-workspace.yaml", { "pnpm-workspace.yaml": "packages:\n  - packages/*\noverrides:\n  'ui@>=1 <3': link:./vendor/ui\n" }],
    ["an override with an absolute path", { "package.json": { ...ROOT_MANIFEST, overrides: { ui: "file:/packages/ui" } } }],
    ["an override with a file URL", { "package.json": { ...ROOT_MANIFEST, overrides: { ui: "file:///packages/ui" } } }],
    ["an override of a bounded version", { "package.json": { ...ROOT_MANIFEST, pnpm: { overrides: { "ui@<3 >1": "1.0.0" } } } }],
    ["an inline pnpm-workspace.yaml map", { "pnpm-workspace.yaml": "packages: [packages/*]\noverrides: { x: 1.0.0, 'ui': 1.0.0 }\n" }],
  ])("give way to another package named in %s", (_case, manifests) => {
    expect(findEntry("packages/ui", "ui", manifests)).toBeUndefined();
  });

  it.each([{ ui: "workspace:*" }, { ui: "link:./packages/ui" }, { ui: "file:packages/ui" }, { "@acme/ui": "1.0.0" }, { "ui>react": "1.0.0" }, { "ui@2>react": "1.0.0" }])(
    "keep their name with the overrides %o",
    (overrides) => {
      expect(findEntry("packages/ui", "ui", { "package.json": { ...ROOT_MANIFEST, pnpm: { overrides } } })).toBe("packages/ui/index.ts");
    },
  );

  it("are looked up once per package, however many directories there are", () => {
    vi.mocked(isWorkspaceMember).mockClear();
    const sources = Array.from({ length: 50 }, (_, index) => `packages/ui/src/${index}/a.ts`);
    createWorkspacePackages(sources, { "package.json": ROOT_MANIFEST, "packages/ui/package.json": { name: "ui" } });

    expect(isWorkspaceMember).toHaveBeenCalledTimes(1);
  });

  it("give way to an installed package of the same name", () => {
    expect(findEntry("packages/ui", "ui", { "package.json": ROOT_MANIFEST }, "/repo/node_modules/ui/index.d.ts")).toBeUndefined();
  });
});

describe("a declared dependency on a workspace member", () => {
  const CATALOG = "packages:\n  - 'packages/*'\ncatalog:\n  react: ^18.0.0\n  'ui': ^2.0.0 # ours\n";

  const findEntry = (spec: string, version = "2.9.0", field = "dependencies"): string | undefined =>
    createWorkspacePackages(["packages/ui/index.ts", "packages/other/index.ts"], {
      "package.json": ROOT_MANIFEST,
      "pnpm-workspace.yaml": CATALOG,
      "packages/ui/package.json": { name: "ui", version },
      "packages/other/package.json": { name: "other", version },
      "packages/app/package.json": { [field]: { ui: spec } },
    }).findEntry("ui", IMPORTER);

  it.each([
    "*", "2.9.0", "v2.9.0", "^ 2.9.0", ">= 2.0.0", "^2.0.0", "~2.9.0", "2.x", ">=2.0.0", "1 - 3", "^1.0.0 || ^2.0.0", "catalog:",
    "workspace:*", "workspace:^", "workspace:~2.9.0", "workspace:ui@*", "workspace:../ui",
    "file:../ui", "link:../ui/", "portal:../ui",
  ])("means the member with %s", (spec) => {
    expect(findEntry(spec)).toBe("packages/ui/index.ts");
  });

  it.each([
    "2.0.0", "^2.10.0", "~2.1.0", "^3.0.0", "<2", "latest", "catalog:legacy", "npm:other@2.9.0", "npm:ui@^2.0.0",
    "github:acme/ui", "workspace:other@*", "workspace:^3.0.0", "workspace:../other",
    "file:../../vendor/ui", "link:../../vendor/ui", "file:../ui.tgz",
  ])("may mean another package with %s", (spec) => {
    expect(findEntry(spec)).toBeUndefined();
  });

  it("ignores a commented catalog entry", () => {
    const workspacePackages = createWorkspacePackages(["packages/ui/index.ts"], {
      "pnpm-workspace.yaml": "packages: [packages/*]\ncatalog:\n  ui: ^1.0.0\n  # was {'ui': ^2.0.0}\n",
      "packages/ui/package.json": { name: "ui", version: "2.9.0" },
      "packages/app/package.json": { dependencies: { ui: "catalog:" } },
    });

    expect(workspacePackages.findEntry("ui", IMPORTER)).toBeUndefined();
  });

  it("means the member when only peerDependencies names it", () => {
    expect(findEntry(">=2.0.0", "2.9.0", "peerDependencies")).toBe("packages/ui/index.ts");
  });

  it.each([
    ["^3.0.0-rc.0", "packages/ui/index.ts"],
    ["3.0.0-rc.1", "packages/ui/index.ts"],
    [">2.0.0", undefined],
    ["<3.0.0-rc.0 || >=2.0.0", undefined],
  ])("needs %s to name the prerelease 3.0.0-rc.1", (spec, entry) => {
    expect(findEntry(spec, "3.0.0-rc.1")).toBe(entry);
  });
});

describe("custom compiler hosts", () => {
  const HOST_ROOT = "/virtual";
  const HOST_SOURCES: Readonly<Record<string, string>> = {
    "/virtual/src/a.ts": "export class Client { send(): void {} }\nexport const client = new Client();",
    "/virtual/src/b.ts": "import * as a from '~virtual';\nexport function run(): void { a.client.send(); }",
  };

  const IN_MEMORY_SOURCES = {
    listFiles: () => ["src/a.ts", "src/b.ts"],
    hasFile: (path: string) => HOST_SOURCES[`${HOST_ROOT}/${path}`] !== undefined,
    readFile: (path: string) => HOST_SOURCES[`${HOST_ROOT}/${path}`],
  };

  /** Keeps its files in a private field, so its methods only work when called on the host itself. */
  class ClassHost implements ts.CompilerHost {
    readonly #sources = HOST_SOURCES;

    getSourceFile(file: string, languageVersion: ts.ScriptTarget): ts.SourceFile | undefined {
      const text = this.readFile(file);
      return text === undefined ? undefined : ts.createSourceFile(file, text, languageVersion, true);
    }

    getDefaultLibFileName(): string { return "/virtual/lib.d.ts"; }
    writeFile(): void {}
    getCurrentDirectory(): string { return HOST_ROOT; }
    getCanonicalFileName(file: string): string { return file; }
    useCaseSensitiveFileNames(): boolean { return true; }
    getNewLine(): string { return "\n"; }
    fileExists(file: string): boolean { return this.#sources[file] !== undefined; }
    readFile(file: string): string | undefined { return this.#sources[file]; }
  }

  const resolveVirtual = (name: string): ts.ResolvedModuleFull | undefined =>
    name === "~virtual" ? { resolvedFileName: "/virtual/src/a.ts", extension: ts.Extension.Ts } : undefined;

  const findSendTarget = (host: ts.CompilerHost): string | undefined =>
    analyzeTypeScriptProject({ root: HOST_ROOT, files: Object.keys(HOST_SOURCES), host })
      .calls.find((call) => call.expression === "a.client.send")?.targetId;

  it("keeps the methods of a class bound to it", () => {
    expect(() => findSendTarget(new ClassHost())).not.toThrow();
  });

  it("can be frozen", () => {
    expect(() => findSendTarget(Object.freeze(createInMemoryCompilerHost(HOST_ROOT, IN_MEMORY_SOURCES)))).not.toThrow();
  });

  it("resolves modules with the host's resolveModuleNameLiterals", () => {
    const resolveModuleNameLiterals = vi.fn((literals: readonly ts.StringLiteralLike[]) =>
      literals.map(({ text }) => ({ resolvedModule: resolveVirtual(text) })));
    findSendTarget(Object.assign(createInMemoryCompilerHost(HOST_ROOT, IN_MEMORY_SOURCES), { resolveModuleNameLiterals }));

    expect(resolveModuleNameLiterals).toHaveBeenCalled();
  });

  it("resolves modules with the host's resolveModuleNames", () => {
    const resolveModuleNames = vi.fn((names: string[]) => names.map(resolveVirtual));
    findSendTarget(Object.assign(createInMemoryCompilerHost(HOST_ROOT, IN_MEMORY_SOURCES), { resolveModuleNames }));

    expect(resolveModuleNames).toHaveBeenCalled();
  });
});
