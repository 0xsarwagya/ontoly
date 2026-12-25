interface Framework {
  readonly header: string;
  readonly routerType: string;
  readonly newRouter: string;
  readonly handlerType: string;
  readonly verbs: { readonly get: string; readonly post: string; readonly remove: string };
  /** Statements that define `group` as the group `/api` of `root`. */
  readonly groupType: string;
  readonly newGroup: string;
  /** Registers `path` and `handler` without a method named after the verb. */
  readonly generic: string;
}

const UPPERCASE_VERBS = { get: "GET", post: "POST", remove: "DELETE" };
const CAPITALIZED_VERBS = { get: "Get", post: "Post", remove: "Delete" };

const FRAMEWORKS: Readonly<Record<string, Framework>> = {
  gin: {
    header: `import (\n"os"\n"github.com/gin-gonic/gin"\n)\nfunc list(c *gin.Context) {}\nfunc show(c *gin.Context) {}`,
    routerType: "*gin.Engine", newRouter: "gin.New()", handlerType: "gin.HandlerFunc", verbs: UPPERCASE_VERBS,
    groupType: "*gin.RouterGroup", newGroup: `group := root.Group("/api")`, generic: `Handle("GET", path, handler)`,
  },
  echo: {
    header: `import (\n"os"\n"github.com/labstack/echo/v4"\n)\nfunc list(c echo.Context) error { return nil }\nfunc show(c echo.Context) error { return nil }`,
    routerType: "*echo.Echo", newRouter: "echo.New()", handlerType: "echo.HandlerFunc", verbs: UPPERCASE_VERBS,
    groupType: "*echo.Group", newGroup: `group := root.Group("/api")`, generic: `Add("GET", path, handler)`,
  },
  fiber: {
    header: `import (\n"os"\n"github.com/gofiber/fiber/v2"\n)\nfunc list(c *fiber.Ctx) error { return nil }\nfunc show(c *fiber.Ctx) error { return nil }`,
    routerType: "*fiber.App", newRouter: "fiber.New()", handlerType: "fiber.Handler", verbs: CAPITALIZED_VERBS,
    groupType: "fiber.Router", newGroup: `group := root.Group("/api")`, generic: `Add("GET", path, handler)`,
  },
  chi: {
    header: `import (\n"net/http"\n"os"\n"github.com/go-chi/chi/v5"\n)\nfunc list(w http.ResponseWriter, r *http.Request) {}\nfunc show(w http.ResponseWriter, r *http.Request) {}`,
    routerType: "chi.Router", newRouter: "chi.NewRouter()", handlerType: "http.HandlerFunc", verbs: CAPITALIZED_VERBS,
    groupType: "chi.Router", newGroup: `group := chi.NewRouter()\nroot.Mount("/api", group)`, generic: `Method("GET", path, handler)`,
  },
};

function listFixtures(framework: Framework): Readonly<Record<string, string>> {
  const { routerType, newRouter, handlerType, groupType, newGroup, generic, verbs: { get, post, remove } } = framework;
  const wrap = (verb: string, body: string) => `func (s *server) ${verb}(path string, handler ${handlerType}) { ${body} }`;
  const server = `type server struct{ router ${routerType} }`;
  const passing = [server, ...[get, post, remove].map((verb) => wrap(verb, `s.router.${verb}(path, handler)`))].join("\n");
  const useServer = `func main() {\ns := &server{router: ${newRouter}}\ns.${get}("/users", list)\n}`;

  return {
    "wrapper, one method used": `${passing}\n${useServer}`,
    "wrapper, never used": passing,
    "wrapper, a generic method": `${server}\n${wrap(get, `s.router.${generic}`)}\n${useServer}`,
    "wrapper, a helper": `${server}\nfunc (s *server) add(path string, handler ${handlerType}) { s.router.${generic} }\n${wrap(get, "s.add(path, handler)")}\n${useServer}`,
    "wrapper, another path": `${server}\n${wrap(get, `s.router.${get}("/v1"+path, handler)`)}\n${useServer}`,
    "wrapper, another handler": `${server}\nfunc adapt(handler ${handlerType}) ${handlerType} { return handler }\n${wrap(get, `s.router.${get}(path, adapt(handler))`)}\n${useServer}`,
    "wrapper, a group": `type server struct{ router ${groupType} }\n${wrap(get, `s.router.${get}(path, handler)`)}\nfunc main() {\nroot := ${newRouter}\n${newGroup}\ns := &server{router: group}\ns.${get}("/users", list)\n}`,
    "wrapper, two servers": `type server struct{ router ${groupType} }\n${wrap(get, `s.router.${get}(path, handler)`)}\nfunc main() {\nroot := ${newRouter}\n${newGroup}\nmounted := &server{router: group}\nmounted.${get}("/users", list)\nother := &server{router: ${newRouter}}\nother.${get}("/orders", show)\n}`,
    "wrapper, a changed path": `${server}\n${wrap(get, `path = "/v1" + path; s.router.${get}(path, handler)`)}\n${useServer}`,
    "wrapper, a run-time path": `${server}\n${wrap(get, `s.router.${get}(path, handler)`)}\nfunc main() {\ns := &server{router: ${newRouter}}\ns.${get}(os.Getenv("PATH"), list)\n}`,
    "wrapper, a route of its own": `${server}\n${wrap(get, `s.router.${get}("/health", show); s.router.${get}(path, handler)`)}\n${useServer}`,
    "wrapper, more arguments": `${server}\ntype options struct{ isPublic bool }\ntype permission string\nconst read permission = "read"\nfunc (s *server) ${get}(path string, handler ${handlerType}, extra ...any) { s.router.${get}(path, handler) }\nfunc main() {\ns := &server{router: ${newRouter}}\ns.${get}("/described", list, "Lists")\ns.${get}("/options", list, options{true})\ns.${get}("/permissions", list, "admin", "root")\ns.${get}("/constant", list, read)\ns.${get}("/flag", list, true)\n}`,
    "wrapper, a handler object": `${server}\ntype listUsers struct{ limit int }\nfunc (s *server) ${get}(path string, endpoint *listUsers) {}\nfunc main() {\ns := &server{router: ${newRouter}}\ns.${get}("/users", &listUsers{})\n}`,
    "wrapper, middleware first": `${server}\nfunc (s *server) ${get}(path string, handlers ...${handlerType}) { s.router.${get}(path, handlers...) }\nfunc main() {\ns := &server{router: ${newRouter}}\ns.${get}("/users", show, list)\n}`,
    "wrapper, key lookups": `type server struct{ router ${routerType} }\nfunc (s *server) ${get}(key string, fallback any) {}\nfunc (s *server) ${remove}(key string, count int) {}\nfunc main() {\ns := &server{router: ${newRouter}}\nid := os.Getenv("ID")\nvar found string\ns.${get}("timeout", 5*len(id))\ns.${get}("database", &found)\ns.${get}(id, &found)\ns.${get}(id+"/limit", 5)\ns.${remove}("session:"+id, 1)\n}`,
    "wrapper, embedded": `type server struct{ ${routerType} }\n${wrap(get, `s.${routerType.split(".")[1]}.${get}(path, handler)`)}\nfunc main() {\ns := &server{${newRouter}}\ns.${get}("/users", list)\n}`,
    "wrapper of a wrapper": `${passing}\ntype outer struct{ inner *server }\nfunc (o *outer) ${get}(path string, handler ${handlerType}) { o.inner.${get}(path, handler) }\nfunc main() {\no := &outer{inner: &server{router: ${newRouter}}}\no.${get}("/users", list)\n}`,
    "wrapper, routers in a map": `type server struct{ routers map[string]${groupType} }\n${wrap(get, `for _, router := range s.routers { router.${get}(path, handler) }`)}\nfunc main() {\ns := &server{}\ns.${get}("/users", list)\n}`,
    "wrapper, no router": `type client struct{}\nfunc (client) ${post}(path string, body any) {}\nfunc main() {\nroot := ${newRouter}\nroot.${post}("/users", list)\nvar c client\nc.${post}("/users", nil)\nc.${post}("/orders", show)\n}`,
    "helper, never called": `func register(router ${groupType}, path string) { router.${get}(path, list) }`,
    "helper, called twice": `func register(router ${groupType}, path string, handler ${handlerType}) { router.${get}(path, handler) }\nfunc main() {\nroot := ${newRouter}\n${newGroup}\nregister(group, "/users", list)\nregister(group, "/orders", show)\n}`,
    "group": `func main() {\nroot := ${newRouter}\n${newGroup}\ngroup.${get}("/users", list)\nroot.${get}("/users", show)\n}`,
    "run-time group": `func register(group ${groupType}) {\ngroup.${get}("/users", list)\n}`,
    "run-time group, empty path": `const empty = ""\nfunc register(group ${groupType}) {\ngroup.${get}("", list)\ngroup.${get}(empty+empty, show)\ngroup.${get}("/", list)\n}`,
    "run-time end beside a parameter": `func main() {\nroot := ${newRouter}\nroot.${get}("/users/{id}", list)\nid := os.Getenv("ID")\nroot.${get}("/users/"+id, show)\n}`,
    "run-time end beside the same start": `func main() {\nroot := ${newRouter}\nroot.${get}("/users/", list)\nid := os.Getenv("ID")\nroot.${get}("/users/"+id, show)\n}`,
    "run-time paths": `func main() {\nroot := ${newRouter}\nfor _, path := range []string{"/a", "/b"} { root.${get}(path, list) }\nfor _, path := range []string{"/c"} { root.${get}(path, show) }\n}`,
  };
}

/** Go sources by name, for each framework. */
export const ROUTER_FIXTURES: readonly (readonly [string, string])[] = Object.entries(FRAMEWORKS).flatMap(([name, framework]) =>
  Object.entries(listFixtures(framework)).map(([title, body]) =>
    [`${name}: ${title}`, `package main\n\n${framework.header}\n\n${body}\n`] as const));
