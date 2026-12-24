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

function callSitesOf(source: string): unknown {
  return compileSources({ "main.py": source }).symbolNamed("script:main.py:main.py")?.metadata?.callSites;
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

  it("reads an __all__ list that holds a comment", () => {
    expect(callsOf({
      "lib/__init__.py": "from .impl import *\n",
      "lib/impl.py": "__all__ = [\n    # public\n    'listed',\n]\ndef listed(): pass\n",
      "main.py": "import lib\ndef run():\n    lib.listed()\n",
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

describe("Python calls on names a function reuses", () => {
  it("read an annotation outside the function whose parameter has the module's name", () => {
    expect(callsOf({
      "config.py": "class Config:\n    def load(self): pass\n",
      "main.py": `
import config
class Runner:
    def __init__(self, config: config.Config):
        self.config = config
    def run(self):
        self.config.load()
`,
    })).toEqual(["Runner.run -> Config.load"]);
  });

  it("keep their target when the method ends with self = None", () => {
    expect(callsOf({
      "main.py": "class Runner:\n    def step(self): pass\n    def run(self):\n        self.step()\n        self = None\n",
    })).toEqual(["Runner.run -> Runner.step"]);
  });

  it("read a type[T] return as the class itself", () => {
    expect(callsWithStore("def pick() -> type[\"Store\"]: return Store\ndef run():\n    pick().save()\n"))
      .toEqual(["run -> Store.save", "run -> pick"]);
  });

  it("count a parameter that defaults to a function as unresolved", () => {
    expect(callSitesOf("def info(): pass\ndef run(info=info):\n    info()\n"))
      .toMatchObject({ resolved: 0, unresolved: [{ line: 3, callee: "info" }] });
  });

  it.each([
    ["a replaced method", "    store.save = stub\n    store.save()\n", "store.save"],
    ["a replaced attribute", "    store.child = stub\n    store.child.save()\n", "store.child.save"],
  ])("list %s as a possible call", (_name, body, callee) => {
    const source = `class Store:\n    child: "Store"\n    def save(self): pass\ndef run(stub):\n    store = Store()\n${body}`;
    expect(callSitesOf(source)).toMatchObject({ resolved: 0, possible: [{ line: 7, callee }] });
  });
});

describe("Python calls on a rebound name", () => {
  it("are listed as unresolved calls on the file", () => {
    const compiled = compileSources({
      "main.py": "class Store:\n    def save(self): pass\ndef run(store: Store, stores):\n    for store in stores:\n        store.save()\n",
    });
    expect(compiled.symbolNamed("script:main.py:main.py")?.metadata?.callSites).toMatchObject({
      unresolved: [{ line: 5, callee: "store.save" }],
    });
  });
});

describe("Python calls in generated code", () => {
  const DEPTH = 6_000;
  const CHAIN_STEPS = 3_000;
  const MAX_MILLISECONDS = 10_000;

  it.each([
    ["concatenated strings", `text = (${'"a" + '.repeat(DEPTH)}"a")\n`],
    ["chained assignment targets", `${"text = ".repeat(DEPTH)}1\n`],
    ["variables that copy each other", Array.from({ length: DEPTH }, (_, index) => `v${index + 1} = v${index}\n`).join("")],
    ["nested Optional types", `def save(store: ${"Optional[".repeat(DEPTH)}Store${"]".repeat(DEPTH)}):\n    store.save()\n`],
    ["nested parentheses", `text = ${"(".repeat(DEPTH)}1${")".repeat(DEPTH)}\n`],
  ])("compiles a file with thousands of %s", (_name, source) => {
    const lastCopy = `v${DEPTH}.save()\n`;
    expect(callsOf({ "main.py": `def f(): pass\nv0 = 1\n${source}def run():\n    f()\n    ${lastCopy}` })).toEqual(["run -> f"]);
  });

  it("compiles thousands of classes that inherit from each other", () => {
    const classes = Array.from({ length: DEPTH }, (_, index) => `class C${index + 1}(C${index}): pass\n`).join("");
    expect(callsOf({ "main.py": `class C0:\n    def save(self): pass\n${classes}def run(last: C${DEPTH}):\n    last.save()\n` }))
      .toEqual(["run -> C0.save"]);
  });

  it("compiles thousands of modules that re-export each other", () => {
    const modules = Array.from({ length: DEPTH }, (_, index) => [`m${index}.py`, `from m${index + 1} import go\n`]);
    expect(callsOf({ ...Object.fromEntries(modules), "main.py": "from m0 import go\ndef f(): pass\ndef run():\n    f()\n    go()\n" }))
      .toEqual(["run -> f"]);
  });

  it("reads a long fluent chain without rereading it at every step", () => {
    const started = performance.now();
    callsOf({ "main.py": `def run(query):\n    query${".where(1)".repeat(CHAIN_STEPS)}\n` });
    expect(performance.now() - started).toBeLessThan(MAX_MILLISECONDS);
  });
});

describe("Python calls with an uncertain target", () => {
  it.each([
    ["an untyped parameter", "def run(store):\n    store.save()\n"],
    ["a union of two classes", "def run(store: Store | OtherStore):\n    store.save()\n"],
    ["a variable that takes two types", "def run(flag):\n    store = Store()\n    if flag:\n        store = OtherStore()\n    store.save()\n"],
    ["a parameter named like an import", "def run(Store):\n    Store.save()\n"],
    ["a base outside the repository", "from vendor import Base\nclass Child(Base, Store): pass\ndef run(child: Child):\n    child.save()\n"],
    ["an annotated parameter assigned another class", "def run(store: Store):\n    store = OtherStore()\n    store.save()\n"],
    ["an annotated parameter reused by a loop", "def run(store: Store, stores):\n    for store in stores:\n        store.save()\n"],
    ["an annotated parameter reused by a with block", "def run(store: Store):\n    with open('p') as store:\n        store.save()\n"],
    ["an annotated parameter reused by a walrus", "def run(store: Store):\n    if (store := open('p')):\n        store.save()\n"],
    ["an annotated parameter converted to a plain value", "def run(store: Store):\n    store = dict(store)\n    store.save()\n"],
    ["a class declared in the function", "def run():\n    class Store: pass\n    store: Store = Store()\n    store.save()\n"],
    ["a class that the class body renames", "class Runner:\n    Store = object\n    def run(self, store: Store):\n        store.save()\n"],
    ["a variable that a nested function rebinds", "def run():\n    store = Store()\n    def swap():\n        nonlocal store\n        store = OtherStore()\n    store.save()\n"],
    ["an attribute later set to another class", "class Runner:\n    store: Store\n    def swap(self):\n        self.store = OtherStore()\n    def run(self):\n        self.store.save()\n"],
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
