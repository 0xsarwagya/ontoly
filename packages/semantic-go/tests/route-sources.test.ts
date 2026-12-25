import { describe, expect, it } from "vitest";
import { generateArtifacts, listRoutes } from "./project";

const GIN = `package main

import "github.com/gin-gonic/gin"

func list() {}
`;
const CHI = `package main

import "github.com/go-chi/chi/v5"

func list() {}
`;

const routesOf = (source: string, others: Readonly<Record<string, string>> = {}) =>
  listRoutes(generateArtifacts({ "main.go": source, ...others }));

/** Each route's name with what is only known at run time before and after its path. */
const describeRoutes = (source: string) => generateArtifacts({ "main.go": source }).symbols
  .filter((symbol) => symbol.kind === "Route")
  .map(({ name, metadata }) => [name, metadata?.unresolvedPrefix, metadata?.unresolvedSuffix]);

describe("Go routers made by one function", () => {
  const FACTORY = `func newRouter() *chi.Mux {\nr := chi.NewRouter()\nreturn r\n}`;

  it.each([
    ["mounted under their own prefixes", FACTORY,
      `users := newRouter()\nusers.Get("/list", list)\nadmin := newRouter()\nadmin.Delete("/purge", list)
      root := chi.NewRouter()\nroot.Mount("/users", users)\nroot.Mount("/admin", admin)`,
      ["DELETE:/admin/purge", "GET:/users/list"]],
    ["of which one is not mounted", FACTORY,
      `public := newRouter()\npublic.Get("/ping", list)\ninternal := newRouter()\ninternal.Get("/debug", list)
      chi.NewRouter().Mount("/internal", internal)`,
      ["GET:/internal/debug", "GET:/ping"]],
    ["of which one is mounted on another", `func newRouter() *chi.Mux {\nr := chi.NewRouter()\nr.Get("/health", list)\nreturn r\n}`,
      `root := newRouter()\nadmin := newRouter()\nroot.Mount("/admin", admin)`,
      ["GET:/admin/health", "GET:/health"]],
    ["with a path of their own", `func newRouter(path string) *chi.Mux {\nr := chi.NewRouter()\nr.Get(path, list)\nreturn r\n}`,
      `root := chi.NewRouter()\nroot.Mount("/a", newRouter("/x"))\nroot.Mount("/b", newRouter("/y"))`,
      ["GET:/a/x", "GET:/b/y"]],
    ["and kept in a struct", `type server struct{ mux *chi.Mux }\n\nfunc newServer() *server { return &server{mux: chi.NewRouter()} }`,
      `a := newServer()\na.mux.Get("/x", list)\nb := newServer()\nb.mux.Get("/y", list)
      root := chi.NewRouter()\nroot.Mount("/a", a.mux)\nroot.Mount("/b", b.mux)`,
      ["GET:/a/x", "GET:/b/y"]],
    ["and mounted by a helper", `${FACTORY}\n\nfunc mount(root chi.Router, api chi.Router) { root.Mount("/api", api) }`,
      `api := newRouter()\napi.Get("/users", list)\nmount(chi.NewRouter(), api)`,
      ["GET:/api/users"]],
  ])("are told apart when %s", (_, declarations, body, routes) => {
    expect(routesOf(`${CHI}\n${declarations}\n\nfunc main() {\n${body}\n}\n`)).toEqual(routes);
  });
});

describe("Go routes and test files", () => {
  it.each([
    ["a mount", `${CHI}\nfunc routes() chi.Router {\nr := chi.NewRouter()\nr.Get("/users", list)\nreturn r\n}\n`,
      `package main\n\nimport "github.com/go-chi/chi/v5"\n\nfunc TestRoutes() { chi.NewRouter().Mount("/test", routes()) }\n`,
      ["GET:/users"]],
    ["a field's router", `${GIN}\ntype server struct{ api *gin.RouterGroup }\n\nfunc (s *server) routes() { s.api.GET("/users", list) }\n\nfunc main() { (&server{api: gin.New().Group("/api")}).routes() }\n`,
      `package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc TestRoutes() { (&server{api: gin.New().Group("/test")}).routes() }\n`,
      ["GET:/api/users"]],
    ["a field's text", `${GIN}\ntype config struct{ base string }\n\nfunc register(c *config) { gin.New().Group(c.base).GET("/users", list) }\n`,
      `package main\n\nfunc TestRoutes() { register(&config{base: "/test"}) }\n`,
      ["GET:/users"]],
  ])("keep %s in a test away from production routes", (_, source, test, routes) => {
    expect(routesOf(source, { "main_test.go": test })).toEqual(routes);
  });
});

describe("Go route paths known in part", () => {
  const withRoute = (route: string, declarations = "") =>
    `${GIN.replace(`import "`, `import (\n"fmt"\n"os"\n"path"\n"`).replace(`gin"\n`, `gin"\n)\n`)}\n${declarations}\n\nfunc main() {\nr := gin.New()\n${route}\n}\n`;

  const DECLARATIONS = `var config struct{ Base string }

var limit = 3

var paths = []string{"/healthz", "/readyz"}

type entry struct{ path string }

var table = []entry{{"/a"}, {"/b"}}

func build(name string) string { return strings.ToLower(name) }`;

  it.each([
    ["ends in an unknown part", `r.GET("/users/"+os.Getenv("V"), list)`, ["GET:/users/", undefined, "{os.Getenv()}"]],
    ["has an unknown part in the middle", `r.Group("/files/"+config.Base).GET("/x", list)`, ["GET:/x", "/files/{config.Base}", undefined]],
    ["is formatted from known text", `r.GET(fmt.Sprintf("/orders/%s", "open"), list)`, ["GET:/orders/open", undefined, undefined]],
    ["is formatted from an unknown number", `r.GET(fmt.Sprintf("/orders/%d", limit), list)`, ["GET:/orders/", undefined, "{limit}"]],
    ["is joined from segments", `r.GET(path.Join("/joined", "x"), list)`, ["GET:/joined/x", undefined, undefined]],
  ])("keep a route whose path %s", (_, route, expected) => {
    expect(describeRoutes(withRoute(route, DECLARATIONS))).toEqual([expected]);
  });

  it.each([
    ["an unknown group", `r.Group(config.Base).GET("", list)`],
    ["an element of a list", `for _, p := range paths {\nr.GET(p, list)\n}`],
    ["a field in a table", `for _, row := range table {\nr.GET(row.path, list)\n}`],
    ["the result of a function", `r.Group("/api").GET(build("x"), list)`],
  ])("make no route of a path that is only %s", (_, route) => {
    expect(describeRoutes(withRoute(route, DECLARATIONS))).toEqual([]);
  });

  it("keep a function's caller for a path that uses its parameter twice", () => {
    const source = `${GIN}\nfunc register(p string) { gin.New().GET(p+"/x"+p, list) }\n\nfunc main() {\nregister("/a")\nregister("/b")\n}\n`;

    expect(routesOf(source)).toEqual(["GET:/a/x/a", "GET:/b/x/b"]);
  });
});

describe("Go prefixes that can change at run time", () => {
  const CONFIG = "type config struct{ Base string }";

  it.each([
    ["a flag sets", `var prefix = "/api"`, `flag.StringVar(&prefix, "prefix", "/api", "")\nr.Group(prefix).GET("/users", list)`, "{prefix}"],
    ["a decoder sets", CONFIG, `cfg := &config{Base: "/api"}\njson.Unmarshal(nil, cfg)\nr.Group(cfg.Base).GET("/users", list)`, "{cfg.Base}"],
    ["a condition sets", "", `var prefix string\nif len(prefix) == 0 {\nprefix = "/api"\n}\nr.Group(prefix).GET("/users", list)`, "{prefix}"],
    ["two objects set", `type server struct{ api *gin.RouterGroup }\n\nfunc (s *server) routes() { s.api.GET("/users", list) }`,
      `a := &server{api: r.Group("/a")}\nb := &server{r.Group("/b")}\na.routes()\nb.routes()`, "{s.api}"],
    ["the elements of a list set", `type server struct{ api *gin.RouterGroup }\n\nfunc (s *server) routes() { s.api.GET("/users", list) }`,
      `(&server{api: r.Group("/a")}).routes()\nservers := []server{{api: r.Group("/b")}}\nservers[0].routes()`, "{s.api}"],
  ])("are not certain when %s them", (_, declarations, body, unresolvedPrefix) => {
    const source = `${GIN.replace(`import "`, `import (\n"encoding/json"\n"flag"\n"`).replace(`gin"\n`, `gin"\n)\n`)}\n${declarations}\n\nfunc main() {\nr := gin.New()\n${body}\n}\n`;

    expect(describeRoutes(source)).toEqual([["GET:/users", unresolvedPrefix, undefined]]);
  });

  it("are not certain when the elements of a named list set them", () => {
    const source = `${GIN}\ntype entry struct{ base string }\n\ntype entries []entry\n\nvar table = entries{{"/a"}, {"/b"}}\n
      func main() {\nonly := entry{base: "/c"}\ngin.New().Group(only.base).GET("/users", list)\n}\n`;

    expect(describeRoutes(source)).toEqual([["GET:/users", "{only.base}", undefined]]);
  });

  it("are certain when one literal sets them", () => {
    const source = `${GIN}\n${CONFIG}\n\nfunc main() {\ncfg := config{Base: "/api"}\ngin.New().Group(cfg.Base).GET("/users", list)\n}\n`;

    expect(describeRoutes(source)).toEqual([["GET:/api/users", undefined, undefined]]);
  });
});

describe("Go routes that share a path", () => {
  it("keep a certain route apart from an uncertain one", () => {
    const source = `${GIN}\nfunc register(g *gin.RouterGroup) { g.GET("/health", list) }\n\nfunc main() { gin.New().GET("/health", list) }\n`;

    expect(describeRoutes(source)).toEqual([["GET:/health", undefined, undefined], ["GET:{g}/health", "{g}", undefined]]);
  });

  it("keep two uncertain routes apart", () => {
    const source = `${GIN}\nvar cfg struct{ Users, Orders string }\n\nfunc main() {\nr := gin.New()\nr.Group(cfg.Users).GET("/:id", list)\nr.Group(cfg.Orders).GET("/:id", list)\n}\n`;

    expect(routesOf(source)).toEqual(["GET:{cfg.Orders}/:id", "GET:{cfg.Users}/:id"]);
  });
});

describe("Go calls that look like routes", () => {
  it.each([
    ["a wrapper", "type router struct{ engine *gin.Engine }\n\nfunc (r *router) GET(path string, f func()) { r.engine.GET(path, f) }",
      `r := &router{engine: gin.New()}\nr.GET("/users", list)`, ["GET:/users"]],
    ["a wrapper that adds a prefix", `type router struct{ *gin.Engine }\n\nfunc (r *router) GET(path string, f func()) { r.Engine.GET("/api"+path, f) }`,
      `r := &router{gin.New()}\nr.GET("/users", list)`, ["GET:/users"]],
    ["a client", "type client struct{}\n\nfunc (client) POST(path string, body any) {}",
      `gin.New().POST("/users", list)\nvar c client\nc.POST("/users", nil)`, ["POST:/users"]],
    ["a client behind an interface", "type client interface{ POST(path string, body any) }\n\ntype user struct{}",
      `var c client\nc.POST("/users", nil)\nc.POST("/users", user{})\nc.POST("/users", "name")`, []],
  ])("leave out those on %s", (_, declarations, body, routes) => {
    expect(routesOf(`${GIN}\n${declarations}\n\nfunc main() {\n${body}\n}\n`)).toEqual(routes);
  });
});

describe("Go calls on types that hold a router", () => {
  const SERVER = `${GIN}\ntype server struct{ engine *gin.Engine }\n\nfunc (s *server) GET(name string, more ...any) {}\n`;
  const callServer = (call: string) => `${SERVER}\nfunc main() {\ns := &server{gin.New()}\nvar id string\n${call}\n}\n`;

  it.each([
    ["a name", `s.GET("timeout", 5*len(id))`],
    ["a pointer", `s.GET("database", &id)`],
    ["a run-time end", `s.GET("session:"+id, 1)`],
  ])("are no routes for a key with %s", (_, call) => {
    expect(routesOf(callServer(call))).toEqual([]);
  });

  it.each([
    ["a variable from another package's function", "metrics"],
    ["an object with methods", "&server{}"],
    ["a value of another package's type", "context.Background()"],
  ])("do not take middleware before %s for the handler", (_, last) => {
    const { relationships } = generateArtifacts({
      "main.go": callServer(`s.GET("/users", list, ${last})`).replace("func main()", "var metrics = gin.WrapH(nil)\n\nfunc main()"),
    });

    expect(relationships.filter(({ type }) => type === "HANDLES")).toEqual([]);
  });

  it.each([
    ["a description", `s.GET("/users", list, "Lists users")`, ["list"]],
    ["options", `s.GET("/users", list, struct{ isPublic bool }{true})`, ["list"]],
    ["only an object", `s.GET("/users", &server{})`, []],
  ])("are routes for a path with %s", (_, call, handlers) => {
    const { symbols, relationships } = generateArtifacts({ "main.go": callServer(call) });
    const handled = relationships.filter(({ type }) => type === "HANDLES").map(({ to }) => to.split(":").at(-1));

    expect([symbols.filter(({ kind }) => kind === "Route").length, handled]).toEqual([1, handlers]);
  });
});

describe("Go routes on routers that cannot be traced", () => {
  it.each([
    ["a reassigned group", "", `r := gin.New()\ng := r.Group("/a")\ng = r.Group("/b")\ng.GET("/users/"+id, list)`, "{g}"],
    ["an interface of the repository", "type routes interface{ GET(string, ...gin.HandlerFunc) }", `var r routes\nr.GET("/users/"+id, list)`, "{r}"],
  ])("are kept for %s", (_, declarations, body, unresolvedPrefix) => {
    const source = `${GIN}\n${declarations}\n\nfunc register(id string) {\n${body}\n}\n`;

    expect(describeRoutes(source)).toEqual([["GET:/users/", unresolvedPrefix, "{id}"]]);
  });
});

describe("Go types that embed a router", () => {
  it.each([
    ["an engine", "gin.Engine", "gin.New()", ["GET:/users"]],
    ["a group", "gin.RouterGroup", `gin.New().Group("/api")`, ["GET:/api/users"]],
  ])("serve the routes of %s", (_, type, router, routes) => {
    const source = `${GIN}\ntype server struct{ *${type} }\n\nfunc main() {\ns := &server{${router}}\ns.GET("/users", list)\n}\n`;

    expect(describeRoutes(source)).toEqual(routes.map((route) => [route, undefined, undefined]));
  });
});

describe("Go routers in code that fans out", () => {
  const LEVELS = 20;

  it("trace a group passed down many levels, twice at each", () => {
    const helpers = Array.from({ length: LEVELS }, (_, level) =>
      `func register${level + 1}(g *gin.RouterGroup) {\nregister${level}(g)\nregister${level}(g)\n}\n`).join("\n");
    const source = `${GIN}\nfunc register0(g *gin.RouterGroup) { g.GET("/users", list) }\n\n${helpers}\nfunc main() { register${LEVELS}(gin.New().Group("/api")) }\n`;

    expect(routesOf(source)).toEqual(["GET:/api/users"]);
  });

  it("tell the callers of a helper apart, however many", () => {
    const paths = Array.from({ length: 300 }, (_, index) => `/r${index}`);
    const calls = paths.map((path) => `register("${path}")`).join("\n");
    const source = `${GIN}\nvar r = gin.New()\n\nfunc register(path string) { r.GET(path, list) }\n\nfunc main() {\n${calls}\n}\n`;

    expect(routesOf(source)).toHaveLength(paths.length);
  });

  it("give up on a router mounted in too many ways", () => {
    const mounts = Array.from({ length: LEVELS }, (_, level) =>
      `r${level + 1} := chi.NewRouter()\nr${level}.Mount("/a", r${level + 1})\nr${level}.Mount("/b", r${level + 1})\n`).join("");
    const source = `${CHI}\nfunc main() {\nr0 := chi.NewRouter()\n${mounts}r${LEVELS}.Get("/users", list)\n}\n`;

    const isCertain = describeRoutes(source).some(([, unresolvedPrefix]) => unresolvedPrefix === undefined);
    expect(isCertain).toBe(false);
  });
});
