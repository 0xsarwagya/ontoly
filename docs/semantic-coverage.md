# Semantic Coverage

Semantic Coverage measures how trustworthy a Software Graph is.

The analyzer does not parse source code. It consumes only `SoftwareGraph` and
answers graph-native quality questions:

- are semantic entities connected?
- do routes have handlers?
- do controllers belong to modules?
- do DI edges target providers instead of package placeholders?
- do calls into repository code resolve to a `CALLS` edge?
- are duplicate routes or controllers present?
- how much relationship evidence is exact, inferred, low-confidence, or missing?

## Package

```ts
import { analyzeSemanticCoverage } from "@0xsarwagya/ontoly-analyzers";

const report = analyzeSemanticCoverage(graph);
```

The analyzer returns:

- coverage percentage
- confidence score
- missing entities
- graph-native diagnostics
- recommendations
- relationship distribution
- confidence histogram

Test files are left out: their nodes, nodes without a file that only test code
touches (such as an environment variable only a test reads), and edges to or
from those nodes count toward no area. A test file is one the semantic index
treats as a test (see [Semantic Index](semantic-index.md)). The report's
`excludedTestFileCount` says how many files were left out, and the human output
prints it.

## CLI

```sh
ontoly coverage .
ontoly coverage . --format markdown
ontoly coverage . --json
```

The command writes:

```text
.ontoly/coverage.json
.ontoly/quality.json
```

## Coverage Areas

- Packages
- Services
- Controllers
- Routes: `Route` nodes with a handler and a mounting edge, out of all `Route` nodes plus the route declarations in FastAPI and Go source that got no node; each missed declaration is listed as `file:line declaration`, such as `app.py:9 @router.get` or `routes.go:12 router.GET`, and `metadata.declaredInSource` gives the number of FastAPI and Go declarations. A Go registration is missed when its whole path is only known at run time.
- Dependency Injection
- Calls: TS/JS, Calls: Python, Calls: Go: resolved call sites out of those whose callee is rooted at `this`/`super` or `self`/`cls`, or is named from a declaration or import in the repository (for Go, a function or method of a package under a `go.mod` module path, or a method of an interface declared in one); calls to built-ins, globals, third-party packages, passed-in callables and constructors are left out, and up to 20 unresolved sites are listed as `file:line callee`. A TypeScript call that stops at a workspace package counts as unresolved when the repository declares its name.
- Configuration
- Workspace
- OpenAPI
- Prisma

Zero coverage is not always a failure. For example, `OpenAPI` and `Prisma`
may be `unknown` when the repository has no contract or schema frontend yet.

## Quality Diagnostics

The analyzer currently detects:

- routes without `HANDLES`
- routes without a controller/module mounting edge
- controllers without module declarations
- service-looking classes without Service nodes
- provider-looking DI targets that still point at `Package`
- duplicate routes
- duplicate controllers
- disconnected configuration nodes

The compiler validator also reports graph-native semantic warnings for the
same core problems during `ontoly build`.
