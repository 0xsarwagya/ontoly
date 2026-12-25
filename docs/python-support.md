# Python Support

Ontoly analyzes Python with a first-class deterministic frontend that emits
the same Software Graph node kinds, relationship kinds, stable IDs,
diagnostics, and query behavior as the JavaScript/TypeScript frontend.

No Python runtime is required to build the graph — Ontoly parses `.py` source
directly.

## Packages

| Layer | Package |
| ----- | ------- |
| Parser | `@0xsarwagya/ontoly-parser-python` |
| Language model | `@0xsarwagya/ontoly-python` |
| Semantic + framework registry | `@0xsarwagya/ontoly-semantic-python` |

## Source files

The frontend discovers:

- `.py`

Python graph symbols use `language: "python"`.

## Modules and imports

Supported import syntax:

- `import mod`
- `import mod as alias`
- `from mod import name`
- `from mod import name as alias`
- `from .rel import name` (relative imports resolved through the package tree)
- `from mod import *` (names resolve through the star, honoring a literal
  `__all__` and leaving out private names; a name that two star imports
  provide resolves to neither)

Import edges carry the resolved target when Ontoly can prove it from the
package graph, and are reported as unresolved otherwise (never guessed).

## Classes, functions, and methods

The Python frontend emits:

- module nodes
- class nodes (with `EXTENDS` edges to parents in the same graph)
- function nodes (module-level, methods, nested)
- decorator edges (`DECORATED_BY`)
- call edges (`CALLS`) for statically resolvable calls
- `exported` flags derived from `__all__` when declared, otherwise from
  Python's leading-underscore convention

## Call resolution

A call gets a `CALLS` edge when the source makes its one target certain. The
frontend follows:

- names re-exported by a package, `from .mod import *` included
- annotations of parameters, variables, attributes and returns, through
  `Optional`, `Union`, `Annotated`, `ClassVar`, `Final` and string annotations
- constructor calls, properties, awaited calls, and return types inferred from
  the returned values
- inherited methods, in Python's method resolution order, up to the first base
  outside the repository

Everything else gets no edge: an untyped parameter, a union of two classes, a
variable that holds two types, an annotated name that is bound again to an
unknown value or another class, or a method behind a third-party base. When the
callee or its receiver is known to be from the repository, the call stays in
the unresolved count of `ontoly coverage`.

Generated code is read up to a limit: a chain of more than 64 attributes and
calls, or a concatenation of more than 64 parts, counts as unknown.

An attribute that the class body sets to `None` has a type only when `self` or an
annotation gives it one. A value assigned through `cls`, the class name or an
instance elsewhere is not read.

A function passed as a value (`schedule(purge_exports)`) is not a call and gets
no edge, as in TypeScript and Go.

## Configuration

Ontoly reads:

- `pyproject.toml` — package name, dependencies, tooling
- `requirements.txt` / `requirements/*.txt` — dependencies
- `setup.cfg` — legacy package metadata
- `Pipfile`, `poetry.lock`, `uv.lock` — dependency locks for provenance

Discovered dependencies feed framework detection (Django, FastAPI, PyTorch,
TensorFlow, Hugging Face, scikit-learn) through the same registry contract
as JS/TS.

## Frameworks

The default Python registry ships 6 analyzers. See the
[Framework Matrix](framework-matrix.md) for the full list of facts each
analyzer emits.

- **Django** — models, views, URL patterns, admin, migrations.
- **FastAPI** — routes on functions and on controller class methods,
  dependencies, request/response Pydantic models. See
  [FastAPI routes](#fastapi-routes).
- **PyTorch** — `nn.Module` classes, `forward()` boundaries,
  `torch.jit.export`, and `torch.inference_mode` scopes.
- **TensorFlow** — Keras layer / model classes, training loops.
- **Hugging Face** — model, tokenizer, pipeline, trainer instantiations from
  `transformers`.
- **scikit-learn** — estimators, transformers, pipelines from `sklearn.*`.

Each analyzer registers deterministic facts through
[Framework Analyzer API](framework-analyzer-api.md).

### FastAPI routes

A route's path joins every prefix above it: `APIRouter(prefix=...)`,
`include_router(..., prefix=...)` and `mount(...)`, nested ones included.
Prefixes may be literals, f-strings, concatenations or variables assigned once.
A router mounted in several places gets one route for each.

When a prefix is computed, a router is assigned twice, its `prefix` is changed
after construction or by a subclass, or it never reaches a `FastAPI()` app, the
route keeps the end of the path that is certain and carries `isPathPartial: true`
in its metadata. A decorator whose own path or methods are computed gets no
route. `ontoly coverage` counts it as missed and lists it as
`file:line decorator`.

A decorated method counts as a route when its receiver is a known router or the
file imports FastAPI, because HTTP clients and caches use the same verbs.

A bare verb such as `@get("/items")` on a function counts when `get` is assigned
from an app or router (`get = app.get`), or imported from Litestar, Starlite,
BlackSheep, Esmerald or Ravyn, also through repository modules and `import *`.
When its origin is not certain and it has a path, coverage counts it as missed.

Not read, and not counted by coverage: a computed path on a receiver that is not
a known router, a bare verb on a method, routes registered with
`add_api_route()`, and routers created in a loop. A router that a factory function returns has an uncertain prefix.

## Determinism

Python sources are sorted before analysis. Module IDs, symbol IDs, source
spans, and evidence are stable across builds. An identical repository
produces the same graph hash every time.

## Static boundaries

Ontoly resolves imports that are statically present in source. Dynamic
`__import__`, `importlib.import_module` with runtime-constructed names,
`exec` / `eval`, metaclass tricks that rewrite the module at import time,
and runtime monkey-patching cannot be proven and are surfaced as unresolved
or low-confidence facts — never guessed.
