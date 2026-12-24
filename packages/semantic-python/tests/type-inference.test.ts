import { describe, expect, it } from "vitest";
import { compileSources } from "./compile-sources";

const STORE = `
class Store:
    def save(self): pass

class OtherStore:
    def save(self): pass
`;

function callsOf(sources: Readonly<Record<string, string>>): readonly string[] {
  return compileSources(sources).edgesOf("CALLS");
}

function callsWithStore(source: string): readonly string[] {
  return callsOf({ "store.py": STORE, "main.py": `from store import OtherStore, Store\n${source}` });
}

describe("Python calls through re-exports", () => {
  const urls = { "services/urls/recipe_urls.py": "def tag_url(): pass\ndef _private(): pass\n" };

  it("follows a star re-export of a module imported by name", () => {
    expect(callsOf({
      ...urls,
      "services/__init__.py": "",
      "services/urls/__init__.py": "from .recipe_urls import *\n",
      "main.py": "from services import urls\ndef run():\n    urls.tag_url()\n",
    })).toEqual(["run -> tag_url"]);
  });

  it("leaves private names out of a star re-export", () => {
    expect(callsOf({
      ...urls,
      "services/__init__.py": "",
      "services/urls/__init__.py": "from .recipe_urls import *\n",
      "main.py": "from services import urls\ndef run():\n    urls._private()\n",
    })).toEqual([]);
  });

  it("leaves names out that __all__ does not list", () => {
    expect(callsOf({
      "lib/__init__.py": "from .impl import *\n",
      "lib/impl.py": "__all__ = ['listed']\ndef listed(): pass\ndef unlisted(): pass\n",
      "main.py": "import lib\ndef run():\n    lib.listed()\n    lib.unlisted()\n",
    })).toEqual(["run -> listed"]);
  });

  it("gives a name that two star imports provide no edge", () => {
    expect(callsOf({
      "lib/__init__.py": "from .first import *\nfrom .second import *\n",
      "lib/first.py": "def load(): pass\n",
      "lib/second.py": "def load(): pass\n",
      "main.py": "import lib\ndef run():\n    lib.load()\n",
    })).toEqual([]);
  });
});

describe("Python calls through types", () => {
  it.each([
    ["an annotated parameter", "def run(store: Store):\n    store.save()\n"],
    ["an optional parameter", "def run(store: Store | None = None):\n    store.save()\n"],
    ["a local variable", "def run():\n    store = Store()\n    store.save()\n"],
    ["an annotated return", "def make() -> Store: ...\ndef run():\n    make().save()\n"],
    ["an inferred return", "def make():\n    return Store()\ndef run():\n    make().save()\n"],
    ["an awaited call", "async def make() -> Store: ...\nasync def run():\n    (await make()).save()\n"],
  ])("resolves a method on %s", (_name, source) => {
    expect(callsWithStore(source)).toContain("run -> Store.save");
  });

  it("follows an attribute of a typed parameter", () => {
    expect(callsWithStore("class Context:\n    store: Store\ndef run(context: Context):\n    context.store.save()\n"))
      .toEqual(["run -> Store.save"]);
  });

  it("follows a property", () => {
    expect(callsWithStore(`
class Repos:
    @property
    def items(self) -> Store: return Store()
def run(repos: Repos):
    repos.items.save()
`)).toContain("run -> Store.save");
  });

  it("resolves an inherited method of a generic base", () => {
    expect(callsOf({
      "main.py": `
from typing import Generic, TypeVar
T = TypeVar("T")
class Repository(Generic[T]):
    def create(self): pass
class Recipes(Repository[int]): pass
def run(recipes: Recipes):
    recipes.create()
`,
    })).toEqual(["run -> Repository.create"]);
  });
});

describe("Python calls with an uncertain target", () => {
  it.each([
    ["an untyped parameter", "def run(store):\n    store.save()\n"],
    ["a union of two classes", "def run(store: Store | OtherStore):\n    store.save()\n"],
    ["a variable that takes two types", "def run(flag):\n    store = Store()\n    if flag:\n        store = OtherStore()\n    store.save()\n"],
    ["a parameter named like an import", "def run(Store):\n    Store.save()\n"],
    ["a base outside the repository", "from vendor import Base\nclass Child(Base, Store): pass\ndef run(child: Child):\n    child.save()\n"],
    ["a function passed as a value", "def job(): pass\ndef run(schedule):\n    schedule(job)\n"],
  ])("gives %s no edge", (_name, source) => {
    expect(callsWithStore(source)).toEqual([]);
  });

  it("counts a call on two possible repository classes as unresolved", () => {
    const compiled = compileSources({
      "store.py": STORE,
      "main.py": "from store import OtherStore, Store\ndef run(store: Store | OtherStore):\n    store.save()\n",
    });
    expect(compiled.symbolNamed("script:main.py:main.py")?.metadata?.callSites)
      .toEqual({ candidates: 1, resolved: 0, unresolved: [{ line: 3, callee: "store.save" }] });
  });
});
