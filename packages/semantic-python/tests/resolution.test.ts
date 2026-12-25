import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CompilerRelationship, CompilerSymbol } from "@0xsarwagya/ontoly-compiler";
import { analyzePythonProject } from "@0xsarwagya/ontoly-python";
import { generatePythonCompilerArtifacts } from "@0xsarwagya/ontoly-semantic-python";

const FIXTURE_ROOT = fileURLToPath(new URL("./fixtures", import.meta.url));
const SHOP_FILES = ["shop/__init__.py", "shop/models.py", "shop/service.py"];
const CLINIC_FILES = ["clinic/__init__.py", "clinic/client.py", "clinic/store.py", "clinic/transport.py"];

function compileFixture(files: readonly string[]) {
  const project = analyzePythonProject({ root: FIXTURE_ROOT, files });
  const { symbols, relationships } = generatePythonCompilerArtifacts({ project });
  const symbolsById = new Map(symbols.map((symbol) => [symbol.id, symbol]));
  const edgesOf = (type: CompilerRelationship["type"], targetKind: CompilerSymbol["kind"]): string[] =>
    relationships
      .filter((edge) => edge.type === type && symbolsById.get(edge.to)?.kind === targetKind)
      .map((edge) => `${label(symbolsById.get(edge.from))} -> ${label(symbolsById.get(edge.to))}`)
      .sort();
  return { relationships, symbolsById, edgesOf };
}

function label(symbol: CompilerSymbol | undefined): string {
  if (!symbol?.file) return `${symbol?.kind}:${symbol?.name}`;
  return symbol.kind === "Script" ? symbol.file : `${symbol.file}:${symbol.name}`;
}

const shop = compileFixture(SHOP_FILES);
const clinic = compileFixture(CLINIC_FILES);
const clinicMethodCalls = clinic.edgesOf("CALLS", "Method");

describe("Python name resolution on a three-file package", () => {
  it("links files that import each other, including imports nested in try and if blocks", () => {
    expect(shop.edgesOf("IMPORTS", "Script")).toEqual([
      "shop/__init__.py -> shop/models.py",
      "shop/__init__.py -> shop/service.py",
      "shop/models.py -> shop/service.py",
      "shop/service.py -> shop/models.py",
    ]);
  });

  it("keeps package nodes for third-party imports only", () => {
    expect(shop.edgesOf("IMPORTS", "Package")).toEqual([
      "shop/models.py -> Package:typing",
      "shop/service.py -> Package:json",
      "shop/service.py -> Package:ujson",
    ]);
  });

  it("resolves same-file, self, module-attribute and function-body-imported calls", () => {
    expect(shop.edgesOf("CALLS", "Function").concat(shop.edgesOf("CALLS", "Method"))).toEqual([
      "shop/__init__.py:describe -> shop/models.py:format_name",
      "shop/models.py:format_name -> shop/models.py:_clean",
      "shop/service.py:checkout -> shop/models.py:format_name",
      "shop/service.py:Order.total -> shop/service.py:Order.subtotal",
      "shop/service.py:checkout -> shop/models.py:Base.save",
    ]);
  });

  it("extends the imported class declaration instead of a phantom node", () => {
    expect(shop.edgesOf("EXTENDS", "Class")).toEqual(["shop/service.py:Order -> shop/models.py:Base"]);
  });

  it("only emits edges whose endpoints are graph nodes", () => {
    const dangling = shop.relationships.filter((edge) => !shop.symbolsById.has(edge.from) || !shop.symbolsById.has(edge.to));
    expect(dangling).toEqual([]);
  });
});

describe("Python calls through instance attributes", () => {
  it("types a field assigned from an annotated __init__ parameter", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:Client.send_through_parameter -> clinic/transport.py:Transport.send",
    );
  });

  it("types a field from its own string Optional annotation and a module attribute", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:Client.load_through_annotation -> clinic/store.py:Store.load",
    );
  });

  it("types a field assigned a constructor call", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:Client.load_through_constructor -> clinic/store.py:Store.load",
    );
  });

  it("follows class-level annotations along a chain of fields", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:Client.send_through_class_annotations -> clinic/transport.py:Transport.send",
    );
  });

  it("finds a method the field's class inherits from its single base", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:Client.send_through_inherited_method -> clinic/transport.py:Transport.send",
    );
  });

  it("finds a field declared on the single base class", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:AuditedClient.send_through_inherited_field -> clinic/transport.py:Transport.send",
    );
  });

  it("resolves self calls to a method inherited from the single base", () => {
    expect(clinicMethodCalls).toContain(
      "clinic/client.py:AuditedClient.resend -> clinic/client.py:Client.send_through_parameter",
    );
  });

  it("gives untyped, third-party, conflicting and unpacked fields no edge", () => {
    const untypedCalls = clinicMethodCalls.filter((edge) => edge.startsWith("clinic/client.py:Client.call_untyped_fields"));
    expect(untypedCalls).toEqual([]);
  });
});

describe("Python call sites", () => {
  it("counts self and repository calls on the file, listing declared names on unknown receivers apart", () => {
    const clientScript = [...clinic.symbolsById.values()].find((symbol) => symbol.kind === "Script" && symbol.file === "clinic/client.py");

    expect(clientScript?.metadata?.callSites).toEqual({
      candidates: 9,
      resolved: 7,
      unresolved: [{ line: 49, callee: "self._conflicting.send" }, { line: 50, callee: "self._unpacked.send" }],
      possible: [{ line: 47, callee: "self._fallback.send" }, { line: 48, callee: "self._http.send" }],
    });
  });

  it("lists calls through imports that match a repository path but do not resolve, and on non-ASCII names", () => {
    const jobs = compileFixture(["jobs/src/billing/invoices.py", "jobs/cron/nightly.py"]);
    const nightlyScript = [...jobs.symbolsById.values()].find((symbol) => symbol.kind === "Script" && symbol.file === "jobs/cron/nightly.py");

    expect(nightlyScript?.metadata?.callSites).toMatchObject({
      possible: [
        { line: 7, callee: "send_invoice" },
        { line: 12, callee: "élément.dumps" },
        { line: 22, callee: "dumps" },
      ],
    });
  });
});
