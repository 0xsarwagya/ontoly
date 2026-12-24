import { describe, expect, it } from "vitest";
import { generateArtifacts } from "./project";
import { analyzeGoProject } from "@0xsarwagya/ontoly-go";
import type { GoProject } from "@0xsarwagya/ontoly-go";
import {
  createDefaultGoFrameworkRegistry,
  createGoFrameworkRegistry,
  generateGoCompilerArtifacts,
} from "@0xsarwagya/ontoly-semantic-go";

function analyzeSource(source: string): GoProject {
  return analyzeGoProject({
    root: "/test",
    files: ["main.go"],
    sourceProvider: () => source,
  });
}

describe("Go semantic bridge", () => {
  it("generates symbols for structs, functions, and imports", () => {
    const project = analyzeSource(`
package main

import "fmt"

type User struct {
	Name string
}

func main() {
	fmt.Println("hello")
}
`);
    const result = generateGoCompilerArtifacts({ project });

    const scriptSym = result.symbols.find((s) => s.kind === "Script");
    expect(scriptSym).toBeDefined();
    expect(scriptSym!.language).toBe("go");

    const classSym = result.symbols.find((s) => s.kind === "Class" && s.name === "User");
    expect(classSym).toBeDefined();
    expect(classSym!.metadata?.goKind).toBe("struct");

    const funcSym = result.symbols.find((s) => s.kind === "Function" && s.name === "main");
    expect(funcSym).toBeDefined();

    const importSym = result.symbols.find((s) => s.kind === "Import" && s.name === "fmt");
    expect(importSym).toBeDefined();
  });

  it("generates CONTAINS relationships", () => {
    const project = analyzeSource(`
package main

type Server struct {
	port int
}

func Start() {}
`);
    const result = generateGoCompilerArtifacts({ project });

    const contains = result.relationships.filter((r) => r.type === "CONTAINS");
    expect(contains.length).toBeGreaterThanOrEqual(2);
  });

  it("generates EXTENDS for embedded structs", () => {
    const project = analyzeSource(`
package main

type Base struct {
	ID int
}

type User struct {
	Base
	Name string
}
`);
    const result = generateGoCompilerArtifacts({ project });

    const extends_ = result.relationships.filter((r) => r.type === "EXTENDS");
    expect(extends_.length).toBe(1);
    expect(extends_[0]!.evidence?.[0]?.description).toContain("embeds Base");
  });

  it("puts Gin routes in the graph, bound to the handler they name", () => {
    const project = analyzeSource(`
package main

import "github.com/gin-gonic/gin"

func listUsers(c *gin.Context) {}

func main() {
	r := gin.Default()
	r.GET("/users", listUsers)
}
`);
    const routeEdges = generateGoCompilerArtifacts({ project }).relationships
      .filter((relationship) => relationship.from === "route:GET:/users")
      .map((relationship) => `${relationship.type} ${relationship.to}`);

    expect(routeEdges.sort()).toEqual(["HANDLES fn:main.go:listUsers", "REGISTERED_IN framework:Gin"]);
  });

  it("takes no header read or cache lookup for a route", () => {
    const project = analyzeSource(`
package main

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

func authorize(request *http.Request, cache map[string]string) string {
	cache.Get("users")
	return request.Header.Get("Authorization")
}

func main() {
	gin.Default()
}
`);
    const routes = generateGoCompilerArtifacts({ project }).symbols.filter((symbol) => symbol.kind === "Route");

    expect(routes).toEqual([]);
  });

  it("generates IMPORTS relationships", () => {
    const project = analyzeSource(`
package main

import "net/http"
`);
    const result = generateGoCompilerArtifacts({ project });

    const imports = result.relationships.filter((r) => r.type === "IMPORTS");
    expect(imports.length).toBe(1);

    const pkgSym = result.symbols.find((s) => s.kind === "Package" && s.name === "net/http");
    expect(pkgSym).toBeDefined();
  });

  it("links calls to the functions and methods declared in the package", () => {
    const project = analyzeSource(`
package main

type Server struct{}

func (s *Server) handle() string { return helper() }

func helper() string { return "ok" }

func main() {
	s := &Server{}
	s.handle()
}
`);
    const result = generateGoCompilerArtifacts({ project });
    const nameById = new Map(result.symbols.map((s) => [s.id, s.name]));

    const calls = result.relationships
      .filter((r) => r.type === "CALLS")
      .map((r) => `${nameById.get(r.from)} -> ${nameById.get(r.to)}`)
      .sort();
    expect(calls).toEqual(["Server.handle -> helper", "main -> Server.handle"]);
  });

  it("leaves calls into imported packages unlinked", () => {
    const project = analyzeSource(`
package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`);
    const result = generateGoCompilerArtifacts({ project });

    expect(result.relationships.filter((r) => r.type === "CALLS")).toEqual([]);
  });

  it("puts a method in its struct when they are declared in different files", () => {
    const sources: Record<string, string> = {
      "server.go": "package main\n\ntype Server struct{}\n",
      "handlers.go": "package main\n\nfunc (s *Server) Handle() {}\n",
    };
    const project = analyzeGoProject({
      root: "/test",
      files: Object.keys(sources),
      sourceProvider: (file) => sources[file],
    });
    const result = generateGoCompilerArtifacts({ project });
    const nameById = new Map(result.symbols.map((s) => [s.id, s.name]));

    const owner = result.relationships.find((r) => r.type === "CONTAINS" && nameById.get(r.to) === "Server.Handle");
    expect(nameById.get(owner?.from ?? "")).toBe("Server");
  });

  it("generates method symbols with receiver metadata", () => {
    const project = analyzeSource(`
package main

type Server struct{}

func (s *Server) Start() {}
`);
    const result = generateGoCompilerArtifacts({ project });

    const methodSym = result.symbols.find((s) => s.kind === "Method");
    expect(methodSym).toBeDefined();
    expect(methodSym!.metadata?.receiverType).toBe("Server");
    expect(methodSym!.metadata?.pointerReceiver).toBe(true);
  });

  it("uses empty registry when none provided and no frameworks detected", () => {
    const project = analyzeSource(`package main`);
    const result = generateGoCompilerArtifacts({
      project,
      registry: createGoFrameworkRegistry([]),
    });

    expect(result.detections).toHaveLength(0);
    expect(result.facts).toHaveLength(0);
  });
});

describe("Go call sites", () => {
  it("counts calls into repository packages that have no edge, leaving the standard library out", () => {
    const sources: Record<string, string> = {
      "go.mod": "module example.com/shop\n\ngo 1.22\n",
      "cmd/main.go": [
        "package main",
        "",
        "import (",
        "\t\"fmt\"",
        "\t\"example.com/shop/store\"",
        ")",
        "",
        "func run() {}",
        "",
        "func main() {",
        "\trun()",
        "\tstore.Open()",
        "\tstore.Generated()",
        "\tfmt.Println(\"ok\")",
        "}",
      ].join("\n"),
      "store/store.go": "package store\n\nfunc Open() {}\n",
    };
    const project = analyzeGoProject({ root: "/test", files: ["cmd/main.go", "store/store.go"], sourceProvider: (file) => sources[file] });
    const mainScript = generateGoCompilerArtifacts({ project }).symbols.find((symbol) => symbol.file === "cmd/main.go" && symbol.kind === "Script");

    expect(mainScript?.metadata?.callSites).toEqual({
      candidates: 3,
      resolved: 2,
      unresolved: [{ line: 13, callee: "store.Generated" }],
    });
  });

  it("resolves calls on typed receivers, renamed packages and generics", () => {
    const sources: Record<string, string> = {
      "go.mod": "module example.com/shop\n\ngo 1.22\n",
      "cmd/main.go": [
        "package main",
        "",
        "import (",
        "\t\"os/exec\"",
        "\t\"example.com/shop/store\"",
        "\t\"example.com/shop/go-util\"",
        "\t\"example.org/forge/v2\"",
        ")",
        "",
        "func main() {",
        "\tshelf := store.Shelf{}",
        "\tshelf.Restock()",
        "\tshelf.Undeclared()",
        "\texec.Command(\"ls\").Restock()",
        "\tutil.Tidy()",
        "\tstore.Load[int](1)",
        "\tforge.Tidy()",
        "\t_ = store.Restock[int](nil)",
        "}",
      ].join("\n"),
      "store/store.go": "package store\n\ntype Shelf struct{}\n\nfunc (s Shelf) Restock() {}\n\nfunc Load[T any](value T) {}\n",
      "go-util/util.go": "package util\n\nfunc Tidy() {}\n",
    };
    const project = analyzeGoProject({ root: "/test", files: Object.keys(sources).filter((file) => file.endsWith(".go")), sourceProvider: (file) => sources[file] });
    const mainScript = generateGoCompilerArtifacts({ project }).symbols.find((symbol) => symbol.file === "cmd/main.go" && symbol.kind === "Script");

    expect(mainScript?.metadata?.callSites).toEqual({
      candidates: 3,
      resolved: 3,
      unresolved: [],
    });
  });

  it("lists declared names called on unknown receivers and through dot imports as possible", () => {
    const sources: Record<string, string> = {
      "go.mod": "module example.com/shop\n\ngo 1.22\n",
      "cmd/main.go": [
        "package main",
        "",
        "import (",
        "\t\"os/exec\"",
        "\t. \"example.org/dsl\"",
        "\t\"example.com/shop/store\"",
        ")",
        "",
        "func main() {",
        "\tfindShelf().Restock()",
        "\tfindShelf().Undeclared()",
        "\tTidy()",
        "\texec.Command(\"ls\").Restock()",
        "\tstore.Restock[int](nil)",
        "\tstore.Hook()",
        "\tstore.Tidy()",
        "}",
      ].join("\n"),
      "store/store.go": "package store\n\ntype Shelf struct{}\n\nvar Hook = func() {}\n\nfunc (s Shelf) Restock() {}\n\nfunc Tidy() {}\n",
    };
    const project = analyzeGoProject({ root: "/test", files: Object.keys(sources).filter((file) => file.endsWith(".go")), sourceProvider: (file) => sources[file] });
    const mainScript = generateGoCompilerArtifacts({ project }).symbols.find((symbol) => symbol.file === "cmd/main.go" && symbol.kind === "Script");

    expect(mainScript?.metadata?.callSites).toEqual({
      candidates: 2,
      resolved: 1,
      unresolved: [{ line: 15, callee: "store.Hook" }],
      possible: [
        { line: 10, callee: "findShelf().Restock" },
        { line: 12, callee: "Tidy" },
      ],
    });
  });

  it.each([
    ["io.Closer", "Close()"],
    ["http.Handler", "ServeHTTP(nil, nil)"],
    ["sort.Interface", "Swap(0, 1)"],
    ["error", "Error()"],
    ["struct{ Run func() }", "Run()"],
  ])("lists a declared name called on a value of type %s as possible", (type, call) => {
    const method = call.slice(0, call.indexOf("("));
    const artifacts = generateArtifacts({
      "own/own.go": `package own\n\ntype Own struct{}\n\nfunc (Own) ${method}() {}\n`,
      "use/use.go": `package use\n\nimport (\n"io"\n"net/http"\n"sort"\n)\n\nfunc use(it ${type}) { it.${call} }\n`,
    });
    const callSites = artifacts.symbols.find((symbol) => symbol.file === "use/use.go" && symbol.kind === "Script")?.metadata?.callSites;

    expect(callSites).toEqual({ candidates: 0, resolved: 0, unresolved: [], possible: [{ line: 9, callee: `it.${method}` }] });
  });

  it.each([
    ["a map", "it map[string]orm.Record", `it["a"].Save`],
    ["a list", "it []orm.Record", "it[0].Save"],
    ["a list in a field", "it struct{ rows []orm.Record }", "it.rows[0].Save"],
  ])("lists a method called on an element of %s as possible", (_, parameter, callee) => {
    const artifacts = generateArtifacts({
      "own/own.go": "package own\n\ntype Own struct{}\n\nfunc (Own) Save() {}\n",
      "use/use.go": `package use\n\nimport "github.com/x/orm"\n\nfunc use(${parameter}) { ${callee}() }\n`,
    });
    const callSites = artifacts.symbols.find((symbol) => symbol.file === "use/use.go" && symbol.kind === "Script")?.metadata?.callSites;

    expect(callSites).toMatchObject({ possible: [{ line: 5, callee }] });
  });

  it.each([
    ["itself", "var root = root.Child()"],
    ["another that is made from it", "var root = other\nvar other = root"],
  ])("ends for a variable made from %s", (_, declarations) => {
    const artifacts = generateArtifacts({
      "a.go": `package a\n\n${declarations}\n\nfunc use() { root.Run() }\n`,
      "b/b.go": "package b\n\ntype T struct{}\n\nfunc (T) Run() {}\n",
    });
    const callSites = artifacts.symbols.find((symbol) => symbol.file === "a.go" && symbol.kind === "Script")?.metadata?.callSites;

    expect(callSites).toMatchObject({ possible: [{ callee: "root.Run" }] });
  });
});

describe("Go framework detection", () => {
  it("detects Gin", () => {
    const project = analyzeSource(`
package main

import "github.com/gin-gonic/gin"

func main() {
	r := gin.Default()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const gin = detections.find((d) => d.framework === "Gin");
    expect(gin?.detected).toBe(true);
    expect(gin?.evidence).toContain("github.com/gin-gonic/gin");
  });

  it("detects Echo", () => {
    const project = analyzeSource(`
package main

import "github.com/labstack/echo/v4"

func main() {
	e := echo.New()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const echo = detections.find((d) => d.framework === "Echo");
    expect(echo?.detected).toBe(true);
  });

  it("detects Fiber", () => {
    const project = analyzeSource(`
package main

import "github.com/gofiber/fiber/v2"

func main() {
	app := fiber.New()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const fiber = detections.find((d) => d.framework === "Fiber");
    expect(fiber?.detected).toBe(true);
  });

  it("detects gRPC", () => {
    const project = analyzeSource(`
package main

import "google.golang.org/grpc"

func main() {
	s := grpc.NewServer()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const grpc = detections.find((d) => d.framework === "gRPC");
    expect(grpc?.detected).toBe(true);
  });

  it("detects GORM", () => {
    const project = analyzeSource(`
package main

import "gorm.io/gorm"

func main() {
	db := gorm.Open()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const gorm = detections.find((d) => d.framework === "GORM");
    expect(gorm?.detected).toBe(true);
  });

  it("detects Chi", () => {
    const project = analyzeSource(`
package main

import "github.com/go-chi/chi/v5"

func main() {
	r := chi.NewRouter()
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const chi = detections.find((d) => d.framework === "Chi");
    expect(chi?.detected).toBe(true);
  });

  it("returns no detections for vanilla Go", () => {
    const project = analyzeSource(`
package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`);
    const registry = createDefaultGoFrameworkRegistry();
    const detections = registry.detect(project);
    const detected = detections.filter((d) => d.detected);
    expect(detected).toHaveLength(0);
  });
});

describe("Go framework analysis", () => {
  it("analyzes Gin handler functions", () => {
    const project = analyzeSource(`
package main

import "github.com/gin-gonic/gin"

func GetUser(c *gin.Context) {}
`);
    const result = generateGoCompilerArtifacts({ project });
    const handlers = result.facts.filter(
      (f) => f.kind === "ControllerDeclared" && (f as { metadata?: { ginKind?: string } }).metadata?.ginKind === "handler",
    );
    expect(handlers.length).toBe(1);
  });

  it("analyzes GORM models via embedded gorm.Model", () => {
    const project = analyzeSource(`
package main

import "gorm.io/gorm"

type Product struct {
	gorm.Model
	Name  string
	Price float64
}
`);
    const result = generateGoCompilerArtifacts({ project });
    const models = result.facts.filter(
      (f) => f.kind === "ProviderDeclared" && (f as { metadata?: { gormKind?: string } }).metadata?.gormKind === "model",
    );
    expect(models.length).toBe(1);
  });
});
