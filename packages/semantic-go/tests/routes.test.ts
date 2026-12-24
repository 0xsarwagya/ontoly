import { describe, expect, it } from "vitest";
import { generateArtifacts, listRoutes } from "./project";

const GIN = "github.com/gin-gonic/gin";
const ECHO = "github.com/labstack/echo/v4";
const FIBER = "github.com/gofiber/fiber/v2";
const CHI = "github.com/go-chi/chi/v5";

function routesOf(importPath: string, body: string, declarations = ""): readonly string[] {
  return listRoutes(generateArtifacts({
    "main.go": `package main\n\nimport "${importPath}"\n\nfunc list() {}\n\n${declarations}\n\nfunc main() {\n${body}\n}\n`,
  }));
}

describe("Go route groups", () => {
  it.each([
    ["Gin", GIN, `api := gin.New().Group("/api")\nusers := api.Group("/users")\nusers.GET("", list)`, ["GET:/api/users"]],
    ["Echo", ECHO, `api := echo.New().Group("/api")\nusers := api.Group("/users")\nusers.GET("/:id", list)`, ["GET:/api/users/:id"]],
    ["Fiber", FIBER, `api := fiber.New().Group("/api")\nusers := api.Group("/users")\nusers.Get("/", list)`, ["GET:/api/users"]],
    ["Chi", CHI, `r := chi.NewRouter()\nr.Route("/api", func(r chi.Router) {\nr.With(list).Get("/users", list)\n})`, ["GET:/api/users"]],
    ["Chi without a path", CHI, `r := chi.NewRouter()\nr.Group(func(r chi.Router) {\nr.Get("/users", list)\n})`, ["GET:/users"]],
  ])("joins the prefixes of %s groups", (_, importPath, body, routes) => {
    expect(routesOf(importPath, body)).toEqual(routes);
  });

  it.each([
    ["a variable", CHI, `api := chi.NewRouter()\napi.Get("/users", list)\nr := chi.NewRouter()\nr.Mount("/api", api)`, ""],
    ["a function's result", CHI, `r := chi.NewRouter()\nr.Mount("/api", users{}.Routes())`,
      `type users struct{}\n\nfunc (u users) Routes() chi.Router {\nr := chi.NewRouter()\nr.Get("/users", list)\nreturn r\n}`],
    ["a Fiber app", FIBER, `api := fiber.New()\napi.Get("/users", list)\nfiber.New().Mount("/api", api)`, ""],
  ])("joins the prefix of a router mounted from %s", (_, importPath, body, declarations) => {
    expect(routesOf(importPath, body, declarations)).toEqual(["GET:/api/users"]);
  });

  it("follows a group passed to a function of another package", () => {
    const routes = listRoutes(generateArtifacts({
      "go.mod": "module example.com/shop\n",
      "users/routes.go": `package users\n\nimport "${GIN}"\n\nconst path = "/users"\n\nfunc Register(group *gin.RouterGroup) { group.GET(path+"/:id", show) }\n\nfunc show(c *gin.Context) {}\n`,
      "main.go": `package main\n\nimport (\n"${GIN}"\n"example.com/shop/users"\n)\n\nfunc main() { users.Register(gin.New().Group("/api")) }\n`,
    }));

    expect(routes).toEqual(["GET:/api/users/:id"]);
  });

  it("registers a function's routes under the group of each caller, with that caller's path", () => {
    const routes = routesOf(
      GIN,
      `r := gin.New()\nregister(r.Group("/v1"), "/users")\nregister(r.Group("/v2"), "/people")`,
      `func register(group *gin.RouterGroup, path string) { group.GET(path, list) }`,
    );

    expect(routes).toEqual(["GET:/v1/users", "GET:/v2/people"]);
  });

  it("keeps the groups that one helper returns to several callers apart", () => {
    const routes = routesOf(
      GIN,
      `r := gin.New()\nversion(r, "/v1").GET("/users", list)\nversion(r, "/v2").GET("/people", list)`,
      `func version(r *gin.Engine, path string) *gin.RouterGroup { return r.Group(path) }`,
    );

    expect(routes).toEqual(["GET:/v1/users", "GET:/v2/people"]);
  });

  it("joins the prefixes of a helper applied twice", () => {
    const routes = routesOf(
      GIN,
      `nest(nest(gin.New().Group(""), "/api"), "/v1").GET("/users", list)`,
      `func nest(group *gin.RouterGroup, path string) *gin.RouterGroup { return group.Group(path) }`,
    );

    expect(routes).toEqual(["GET:/api/v1/users"]);
  });

  it("follows a group kept in a struct field", () => {
    const routes = routesOf(
      GIN,
      `s := &server{api: gin.New().Group("/api")}\ns.routes()`,
      `type server struct{ api *gin.RouterGroup }\n\nfunc (s *server) routes() { s.api.GET("/users", list) }`,
    );

    expect(routes).toEqual(["GET:/api/users"]);
  });

  it("stops at a function that passes its group to itself", () => {
    const routes = routesOf(
      GIN,
      `nest(gin.New().Group("/api"), 3)`,
      `func nest(group *gin.RouterGroup, depth int) {\ngroup.GET("/users", list)\nnest(group.Group("/a"), depth-1)\nnest(group.Group("/b"), depth-1)\n}`,
    );

    expect(routes).toContain("GET:/api/users");
  });

  it("ignores the prefix a test gives production routes", () => {
    const routes = listRoutes(generateArtifacts({
      "routes.go": `package main\n\nimport "${GIN}"\n\nfunc list() {}\n\nfunc register(g *gin.RouterGroup) { g.GET("/users", list) }\n\nfunc main() { register(gin.New().Group("/api")) }\n`,
      "routes_test.go": `package main\n\nimport "${GIN}"\n\nfunc TestRoutes() { register(gin.New().Group("/test")) }\n`,
    }));

    expect(routes).toEqual(["GET:/api/users"]);
  });
});

describe("Go routes with an uncertain prefix", () => {
  const findRoute = (body: string, declarations = "") => generateArtifacts({
    "main.go": `package main\n\nimport "${GIN}"\n\nvar config struct{ Root string }\n\nfunc list() {}\n\n${declarations}\n\nfunc main() {\n${body}\n}\n`,
  }).symbols.find((symbol) => symbol.kind === "Route");

  it("names the part that is only known at run time", () => {
    const route = findRoute(`gin.New().Group(config.Root).Group("/api").GET("/users", list)`);

    expect([route?.name, route?.metadata?.unresolvedPrefix]).toEqual(["GET:/api/users", "{config.Root}"]);
  });

  it("does not choose between two groups assigned to one variable", () => {
    const route = findRoute(`r := gin.New()\ngroup := r.Group("/v1")\ngroup = r.Group("/v2")\ngroup.GET("/users", list)`);

    expect([route?.name, route?.metadata?.unresolvedPrefix]).toEqual(["GET:/users", "{group}"]);
  });

  it("does not invent a caller", () => {
    const route = findRoute("", `func register(group *gin.RouterGroup) { group.GET("/users", list) }`);

    expect([route?.name, route?.metadata?.unresolvedPrefix]).toEqual(["GET:/users", "{group}"]);
  });
});
