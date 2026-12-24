import { describe, expect, it } from "vitest";
import { compileSources } from "./compile-sources";

const RECIPES_ROUTER = `
from fastapi import APIRouter
router = APIRouter(prefix="/recipes")

@router.get("")
def list_recipes(): pass
`;

function routesOf(sources: Readonly<Record<string, string>>): readonly string[] {
  return compileSources(sources).routes;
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
