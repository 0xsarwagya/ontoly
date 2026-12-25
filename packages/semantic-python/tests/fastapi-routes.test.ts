import { describe, expect, it } from "vitest";
import { analyzePythonProject } from "@0xsarwagya/ontoly-python";
import { generatePythonCompilerArtifacts } from "@0xsarwagya/ontoly-semantic-python";
import { compileSources, type CompiledSources } from "./compile-sources";

const RECIPES_ROUTER = `
from fastapi import APIRouter
router = APIRouter(prefix="/recipes")

@router.get("")
def list_recipes(): pass
`;

function routesOf(sources: Readonly<Record<string, string>>): readonly string[] {
  return compileSources(sources).routes;
}

const BARE_ROUTE = '@get("/users")\ndef list_users(): pass\n';

// How often the analysis scans the project's mutations for a router subclass with this many routes.
function countMutationReads(routeCount: number): number {
  const routes = Array.from({ length: routeCount }, (_, index) => `@router.get("/${index}")\ndef route${index}(): pass\n`).join("");
  const source = `
from fastapi import APIRouter
class Router(APIRouter):
    def __init__(self, prefix="", **options):
        super().__init__(prefix=prefix, **options)
router = Router(prefix="/users")
${routes}`;
  const { mutations, ...rest } = analyzePythonProject({ root: "/test", files: ["app.py"], sourceProvider: () => source });
  let readCount = 0;
  const project = {
    ...rest,
    get mutations() {
      readCount++;
      return mutations;
    },
  };
  generatePythonCompilerArtifacts({ project });
  return readCount;
}

function partialPathsOf(compiled: CompiledSources): Readonly<Record<string, boolean>> {
  return Object.fromEntries(compiled.routes.map((name) =>
    [name, compiled.symbolNamed(`route:${name}`)?.metadata?.isPathPartial === true]));
}

describe("FastAPI routes on controller classes", () => {
  const controller = compileSources({
    "app.py": `
from fastapi import APIRouter, FastAPI
app = FastAPI()
router = APIRouter(prefix="/recipes")

@controller(router)
class RecipeController:
    @router.post("/create/url", status_code=201)
    async def create_from_url(self): pass

    def helper(self): pass

app.include_router(router, prefix="/api")
`,
  });

  it("declares a route for a decorated method", () => {
    expect(controller.routes).toEqual(["POST:/api/recipes/create/url"]);
  });

  it("binds the route to its method", () => {
    expect(controller.edgesOf("HANDLES")).toEqual(["POST:/api/recipes/create/url -> RecipeController.create_from_url"]);
  });

  it("counts the declared routes on the file", () => {
    expect(controller.symbolNamed("script:app.py:app.py")?.metadata?.routeDeclarations).toEqual({ declared: 1, missing: [] });
  });
});

describe("FastAPI router prefixes", () => {
  it("joins nested routers across packages", () => {
    expect(routesOf({
      "main.py": `
from fastapi import FastAPI
from routes import router
app = FastAPI()
def register():
    app.include_router(router)
register()
`,
      "routes/__init__.py": `
from fastapi import APIRouter
from . import recipes
router = APIRouter(prefix="/api")
router.include_router(recipes.router, prefix="/v1")
`,
      "routes/recipes.py": RECIPES_ROUTER,
    })).toEqual(["GET:/api/v1/recipes"]);
  });

  it("reads constants, f-strings and concatenation", () => {
    expect(routesOf({
      "app.py": `
from fastapi import APIRouter, FastAPI
base = "/organizers"
version = "/v1"
app = FastAPI()
router = APIRouter(prefix=f"{base}/tags")
app.include_router(router, prefix="/api" + version)

@router.get("/{tag_id}")
def get_tag(tag_id): pass
`,
    })).toEqual(["GET:/api/v1/organizers/tags/{tag_id}"]);
  });

  it("follows a router subclass that forwards its prefix", () => {
    expect(routesOf({
      "app.py": `
from fastapi import APIRouter, FastAPI
class UserRouter(APIRouter):
    def __init__(self, tags=None, prefix="", **kwargs):
        super().__init__(tags=tags, prefix=prefix, **kwargs)
app = FastAPI()
router = UserRouter(prefix="/users")
app.include_router(router)

@router.get("/self")
def me(): pass
`,
    })).toEqual(["GET:/users/self"]);
  });

  it("declares one route per place a router is mounted", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
from recipes import router
app = FastAPI()
app.include_router(router, prefix="/v1")
app.include_router(router, prefix="/v2")
`,
      "recipes.py": RECIPES_ROUTER,
    })).toEqual(["GET:/v1/recipes", "GET:/v2/recipes"]);
  });

  it("keeps a certain mount next to one with a computed prefix", () => {
    const compiled = compileSources({
      "app.py": `
from fastapi import FastAPI
from recipes import router
from settings import load_prefix
app = FastAPI()
app.include_router(router, prefix="/v1")
app.include_router(router, prefix=load_prefix())
`,
      "recipes.py": RECIPES_ROUTER,
    });
    expect(partialPathsOf(compiled)).toEqual({ "GET:/recipes": true, "GET:/v1/recipes": false });
  });

  it("drops the slash that ends a mount path", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
users = FastAPI()
app.mount("/users/", users)
@users.get("/self")
def me(): pass
`,
    })).toEqual(["GET:/users/self"]);
  });

  it("reads names that the class body binds", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
PATH = "/module"
class Users:
    PATH = "/users"
    @app.get(PATH)
    def list(self): pass
`,
    })).toEqual(["GET:/users"]);
  });

  it("reads api_route methods next to a comment", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
@app.api_route("/ping", methods=[
    "GET",  # browsers
    "HEAD",
])
def ping(): pass
`,
    })).toEqual(["GET:/ping", "HEAD:/ping"]);
  });

  it("ignores where a test mounts an application router", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
from recipes import router
app = FastAPI()
app.include_router(router, prefix="/api")
`,
      "recipes.py": RECIPES_ROUTER,
      "tests/test_recipes.py": `
from fastapi import FastAPI
from recipes import router
app = FastAPI()
app.include_router(router, prefix="/test")
`,
    })).toEqual(["GET:/api/recipes"]);
  });

  it("declares a route for each literal method of api_route", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
@app.api_route("/ping", methods=["GET", "HEAD"])
def ping(): pass
`,
    })).toEqual(["GET:/ping", "HEAD:/ping"]);
  });
});

describe("FastAPI routes the source leaves uncertain", () => {
  const partial = compileSources({
    "app.py": `
from fastapi import FastAPI
from recipes import router
from settings import load_prefix
app = FastAPI()
app.include_router(router, prefix=load_prefix())
`,
    "recipes.py": RECIPES_ROUTER,
  });

  it("keeps only the certain end of a path below a computed prefix", () => {
    expect(partial.routes).toEqual(["GET:/recipes"]);
  });

  it("marks that path as partial", () => {
    expect(partial.symbolNamed("route:GET:/recipes")?.metadata?.isPathPartial).toBe(true);
  });

  it("does not use the prefix of a router that is assigned twice", () => {
    const { routes } = compileSources({
      "app.py": `
from fastapi import APIRouter, FastAPI
app = FastAPI()
router = APIRouter(prefix="/old")
router = APIRouter(prefix="/new")
app.include_router(router)
@router.get("/items")
def items(): pass
`,
    });
    expect(routes).toEqual(["GET:/items"]);
  });

  it.each([
    ["assigned after construction", 'router = APIRouter()\nrouter.prefix = "/late"'],
    ["set by a subclass through its options", `class Admin(APIRouter):
    def __init__(self, **kwargs):
        kwargs["prefix"] = "/admin"
        super().__init__(**kwargs)
router = Admin()`],
    ["set by a subclass on itself", `class Admin(APIRouter):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.prefix = "/admin"
router = Admin()`],
  ])("marks a path below a prefix %s as partial", (_name, router) => {
    const compiled = compileSources({
      "app.py": `
from fastapi import APIRouter, FastAPI
app = FastAPI()
${router}
app.include_router(router)
@router.get("/items")
def items(): pass
`,
    });
    expect(partialPathsOf(compiled)).toEqual({ "GET:/items": true });
  });

  it("does not mark a certain route that shares its path with a partial one", () => {
    const compiled = compileSources({
      "app.py": `
from fastapi import APIRouter, FastAPI
app = FastAPI()
unmounted = APIRouter()
@unmounted.get("/health")
def other(): pass
@app.get("/health")
def health(): pass
`,
    });
    expect(partialPathsOf(compiled)).toEqual({ "GET:/health": false });
  });

  it("limits the routes of routers that are included twice at every level", () => {
    const levels = Array.from({ length: 40 }, (_, level) => `
r${level + 1} = APIRouter()
r${level}.include_router(r${level + 1}, prefix="/a")
r${level}.include_router(r${level + 1}, prefix="/b")`).join("");
    expect(routesOf({
      "app.py": `
from fastapi import APIRouter, FastAPI
r0 = FastAPI()${levels}
@r40.get("/items")
def items(): pass
`,
    }).length).toBeLessThanOrEqual(64);
  });

  it("gives a path that is defined through itself no route", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
path = ${"path + ".repeat(30)}path
@app.get(path)
def items(): pass
`,
    })).toEqual([]);
  });

  it("survives routers that include each other", () => {
    expect(routesOf({
      "app.py": `
from fastapi import APIRouter
first = APIRouter(prefix="/first")
second = APIRouter(prefix="/second")
first.include_router(second)
second.include_router(first)
@first.get("/items")
def items(): pass
`,
    })).toHaveLength(1);
  });

  it("reports a computed path as a declaration without a route", () => {
    const compiled = compileSources({
      "app.py": `
from fastapi import FastAPI
from settings import health_path
app = FastAPI()
@app.get(health_path())
def health(): pass
`,
    });
    expect(compiled.symbolNamed("script:app.py:app.py")?.metadata?.routeDeclarations)
      .toEqual({ declared: 1, missing: [{ line: 5, declaration: "@app.get" }] });
  });

  it("gives a route with computed methods no node", () => {
    expect(routesOf({
      "app.py": `
from fastapi import FastAPI
app = FastAPI()
@app.api_route("/ping", methods=["GET", *EXTRA_METHODS])
def ping(): pass
`,
    })).toEqual([]);
  });

  it("keeps a bare verb decorator on a function as a route", () => {
    expect(routesOf({
      "app.py": `
from litestar import get
@get("/items")
def items(): pass
`,
    })).toEqual(["GET:/items"]);
  });

  it.each<[string, Readonly<Record<string, string>>]>([
    ["an app's verb", { "app.py": `from fastapi import FastAPI\napp = FastAPI()\nget = app.get\n${BARE_ROUTE}` }],
    ["the verb of another framework's router", {
      "app.py": `from blacksheep import Application\napp = Application()\nget = app.router.get\n${BARE_ROUTE}`,
    }],
    ["a verb assigned in another module", {
      "web.py": "from fastapi import FastAPI\napp = FastAPI()\nget = app.get\n",
      "app.py": `from web import get\n${BARE_ROUTE}`,
    }],
    ["a verb that a repository module re-exports", {
      "web.py": "from litestar import get\n",
      "app.py": `from web import get\n${BARE_ROUTE}`,
    }],
    ["a verb assigned from an imported name", { "app.py": `from litestar import get as _get\nget = _get\n${BARE_ROUTE}` }],
    ["a verb re-exported by assignment", {
      "web.py": "from litestar import get as _get\nget = _get\n",
      "app.py": `from web import get\n${BARE_ROUTE}`,
    }],
    ["a verb from a wildcard import", { "app.py": `from litestar import *\n${BARE_ROUTE}` }],
    ["a verb from a re-exported wildcard import", {
      "web.py": "from litestar import *\n",
      "app.py": `from web import *\n${BARE_ROUTE}`,
    }],
  ])("reads a bare decorator that is %s", (_name, sources) => {
    expect(routesOf(sources)).toEqual(["GET:/users"]);
  });

  it("reads the method from the framework's name, not from the local one", () => {
    expect(routesOf({ "app.py": `from litestar import post as get\n${BARE_ROUTE}` })).toEqual(["POST:/users"]);
  });

  it("joins the router's prefix to a bare verb of the router", () => {
    expect(routesOf({
      "app.py": `
from fastapi import APIRouter, FastAPI
app = FastAPI()
router = APIRouter(prefix="/v1")
app.include_router(router)
get = router.get
${BARE_ROUTE}`,
    })).toEqual(["GET:/v1/users"]);
  });

  it.each([
    ["could come from either of two wildcard imports", "from litestar import *\nfrom vendor import *\n"],
    ["belongs to an app of unknown origin", "from vendor import app\nget = app.get\n"],
    ["is assigned twice", "from fastapi import FastAPI\napp = FastAPI()\nget = app.get\nget = wrap(get)\n"],
    ["the file defines beside a wildcard import", "from litestar import *\ndef get(path): pass\n"],
  ])("counts a bare verb as missed when it %s", (_name, setup) => {
    const compiled = compileSources({ "app.py": `${setup}${BARE_ROUTE}` });
    expect(compiled.symbolNamed("script:app.py:app.py")?.metadata?.routeDeclarations)
      .toMatchObject({ declared: 1, missing: [{ declaration: "@get" }] });
  });

  it("counts a bare framework verb with a computed path as missed", () => {
    const compiled = compileSources({
      "app.py": "import settings\nfrom litestar import get\n@get(settings.USERS)\ndef users(): pass\n",
    });
    expect(compiled.symbolNamed("script:app.py:app.py")?.metadata?.routeDeclarations).toMatchObject({ declared: 1 });
  });

  it("does not count a bare verb of a tracer or a patching library", () => {
    const compiled = compileSources({
      "jobs.py": `
from vendor import mock, tracer
trace = tracer.trace
patch = mock.patch
@trace()
def load(): pass
@patch("app.load")
def check(): pass
`,
    });
    expect(compiled.symbolNamed("script:jobs.py:jobs.py")?.metadata?.routeDeclarations).toBeUndefined();
  });

  it.each(["trace", "options", "patch"])("does not take a bare @%s() of another library for a route", (verb) => {
    expect(routesOf({
      "jobs.py": `
from app.tracing import ${verb}
@${verb}()
def job(): pass
`,
    })).toEqual([]);
  });

  it("counts a computed path on a router from a factory function as missed", () => {
    const compiled = compileSources({
      "app.py": `
from fastapi import APIRouter
import settings
def make_router():
    router = APIRouter()
    return router
router = make_router()
@router.get(settings.HEALTH)
def health(): pass
`,
    });
    expect(compiled.symbolNamed("script:app.py:app.py")?.metadata?.routeDeclarations)
      .toEqual({ declared: 1, missing: [{ line: 8, declaration: "@router.get" }] });
  });

  it("checks a router subclass once, not for every route", () => {
    expect(countMutationReads(50)).toBe(countMutationReads(1));
  });

  it("does not take the methods of an HTTP client or a cache for routes", () => {
    expect(routesOf({
      "client.py": `
import uplink
class Client:
    @uplink.get("/users")
    def users(self): pass
    @cache.get("/key")
    def cached(self): pass
`,
    })).toEqual([]);
  });

  it("does not take a mock patch for a route", () => {
    expect(routesOf({
      "test_app.py": `
from unittest import mock
from fastapi import FastAPI
@mock.patch("shop.settings.load")
def test_load(load): pass
`,
    })).toEqual([]);
  });
});
