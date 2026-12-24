import { describe, expect, it } from "vitest";
import { generateArtifacts, listCalls, listUnresolvedCallees } from "./project";

const GO_MOD = "module example.com/shop/v2\n\ngo 1.22\n";
const STORE = `
package store

type Store struct{ Log *Logger }

type Logger struct{}

type Reader interface{ Read() string }

type Windows []*Window

type Window struct{}

type Generic[T any] struct{ item T }

func New() (*Store, error) { return &Store{}, nil }

func Default() Reader { return nil }

func Map[T any](item T) T { return item }

func (s *Store) Save() {}

func (s *Store) Windows() *Windows { return nil }

func (l *Logger) Print() {}

func (w *Windows) CanSync() bool { return true }

func (w *Window) Open() {}

func (g *Generic[T]) Get() T { return g.item }
`;

function analyzeMain(imports: string, body: string, declarations = "") {
  return generateArtifacts({
    "go.mod": GO_MOD,
    "store/store.go": STORE,
    "cmd/main.go": `package main\n\nimport (\n${imports}\n)\n\n${declarations}\n\nfunc main() {\n${body}\n}\n`,
  });
}

const STORE_IMPORT = `"example.com/shop/v2/store"`;
const callsFromMain = (...targets: readonly string[]) => targets.map((target) => `fn:cmd/main.go:main -> ${target}`);

describe("Go calls into other packages", () => {
  it.each([
    ["a function", STORE_IMPORT, "store.New()", ["fn:store/store.go:New"]],
    ["a function through an alias", `db ${STORE_IMPORT}`, "db.New()", ["fn:store/store.go:New"]],
    ["a function through a dot import", `. ${STORE_IMPORT}`, "New()", ["fn:store/store.go:New"]],
    ["a generic function", STORE_IMPORT, "store.Map[int](1)", ["fn:store/store.go:Map"]],
    ["a method of a declared variable", STORE_IMPORT, "var s store.Store\ns.Save()", ["method:store/store.go:Store.Save"]],
    ["a method of a literal", STORE_IMPORT, "s := &store.Store{}\ns.Save()", ["method:store/store.go:Store.Save"]],
    ["a method of a field", STORE_IMPORT, "s := store.Store{}\ns.Log.Print()", ["method:store/store.go:Logger.Print"]],
    ["a method value of a range element", STORE_IMPORT, "var all store.Windows\nfor _, one := range all {\none.Open()\n}",
      ["method:store/store.go:Window.Open"]],
    ["a method after a type assertion", STORE_IMPORT, "var x any\nif s, ok := x.(*store.Store); ok {\ns.Save()\n}",
      ["method:store/store.go:Store.Save"]],
    ["a method in a type switch", STORE_IMPORT, "var x any\nswitch s := x.(type) {\ncase *store.Logger, int:\ncase *store.Store:\ns.Save()\n}",
      ["method:store/store.go:Store.Save"]],
    ["a method of a test table's field", STORE_IMPORT, "for _, tt := range []struct{ name string; s *store.Store }{} {\ntt.s.Save()\n}",
      ["method:store/store.go:Store.Save"]],
  ])("links %s", (_, imports, body, targets) => {
    expect(listCalls(analyzeMain(imports, body))).toEqual(callsFromMain(...targets));
  });

  it("follows the results of calls", () => {
    const calls = listCalls(analyzeMain(STORE_IMPORT, "s, _ := store.New()\ns.Windows().CanSync()"));

    expect(new Set(calls)).toEqual(new Set(callsFromMain(
      "fn:store/store.go:New",
      "method:store/store.go:Store.Windows",
      "method:store/store.go:Windows.CanSync",
    )));
  });

  it("links a method promoted from an embedded type of another package", () => {
    const calls = listCalls(analyzeMain(STORE_IMPORT, "app{}.Save()", "type app struct{ *store.Store }"));

    expect(calls).toEqual(callsFromMain("method:store/store.go:Store.Save"));
  });

  it("links a call in a package-level initializer to its file", () => {
    const calls = listCalls(analyzeMain(STORE_IMPORT, "", "var shared, _ = store.New()"));

    expect(calls).toEqual(["script:cmd/main.go:cmd/main.go -> fn:store/store.go:New"]);
  });

  it("resolves imports of every module in the repository", () => {
    const calls = listCalls(generateArtifacts({
      "go.mod": "module example.com/shop\n",
      "engine/go.mod": "module example.com/shop/engine/v3\n",
      "engine/sync/sync.go": "package sync\n\nfunc Run() {}\n",
      "main.go": `package main\n\nimport "example.com/shop/engine/v3/sync"\n\nfunc main() { sync.Run() }\n`,
    }));

    expect(calls).toEqual(["fn:main.go:main -> fn:engine/sync/sync.go:Run"]);
  });

  it("names a package by its package clause, not its directory", () => {
    const calls = listCalls(generateArtifacts({
      "go.mod": GO_MOD,
      "go-store/store.go": "package store\n\nfunc Open() {}\n",
      "main.go": `package main\n\nimport "example.com/shop/v2/go-store"\n\nfunc main() { store.Open() }\n`,
    }));

    expect(calls).toEqual(["fn:main.go:main -> fn:go-store/store.go:Open"]);
  });

  it("tells a package from its external tests", () => {
    const calls = listCalls(generateArtifacts({
      "go.mod": GO_MOD,
      "store/store.go": "package store\n\nfunc Open() {}\n",
      "store/store_test.go": `package store_test\n\nimport "example.com/shop/v2/store"\n\nfunc Open() {}\n\nfunc TestOpen() { store.Open() }\n`,
    }));

    expect(calls).toEqual(["fn:store/store_test.go:TestOpen -> fn:store/store.go:Open"]);
  });
});

describe("Go calls with an uncertain target", () => {
  it.each([
    ["an interface method", STORE_IMPORT, "store.Default().Read()", ["fn:store/store.go:Default"], ["store.Default().Read"]],
    ["a method the package only declares for another type", `"net/http"`, "var r http.Request\nr.Header.Get(\"x\")", [], ["r.Header.Get"]],
    ["a method on a value of unknown type", `"example.org/lib"`, "lib.Open().Save()", [], ["lib.Open().Save"]],
    ["a third-party function", `"example.org/lib"`, "lib.New()", [], []],
    ["a method of a type parameter's value", STORE_IMPORT, "var g store.Generic[*store.Store]\ng.Get().Save()",
      ["method:store/store.go:Generic.Get"], ["g.Get().Save"]],
  ])("leaves %s without an edge", (_, imports, body, targets, unresolved) => {
    const artifacts = analyzeMain(imports, body, "type local struct{}\n\nfunc (l local) Get(name string) {}\n\nfunc (l local) Save() {}");

    expect([listCalls(artifacts), listUnresolvedCallees(artifacts)]).toEqual([callsFromMain(...targets), unresolved]);
  });

  it("does not take a local variable for an import of the same name", () => {
    const calls = listCalls(analyzeMain(STORE_IMPORT, "store := newLocal()\nstore.New()", "func newLocal() any { return nil }"));

    expect(calls).toEqual(callsFromMain("fn:cmd/main.go:newLocal"));
  });

  it("does not take a parameter for a function of the same name", () => {
    const calls = listCalls(analyzeMain(`"fmt"`, "", "func run() {}\n\nfunc each(run func()) { run() }"));

    expect(calls).toEqual([]);
  });

  it("leaves a function declared under several build tags without an edge", () => {
    const artifacts = generateArtifacts({
      "go.mod": GO_MOD,
      "shell/run_unix.go": "package shell\n\nfunc Run() {}\n",
      "shell/run_windows.go": "package shell\n\nfunc Run() {}\n",
      "main.go": `package main\n\nimport "example.com/shop/v2/shell"\n\nfunc main() { shell.Run() }\n`,
    });

    expect([listCalls(artifacts), listUnresolvedCallees(artifacts)]).toEqual([[], ["shell.Run"]]);
  });

  it("does not look past an embedded type it cannot read", () => {
    const calls = listCalls(analyzeMain(
      `"example.org/lib"\n${STORE_IMPORT}`,
      "app{}.Save()",
      "type base struct{ store.Store }\n\ntype app struct {\n\tlib.Client\n\tbase\n}",
    ));

    expect(calls).toEqual([]);
  });
});
