# Go Support

Ontoly analyzes Go with a first-class deterministic frontend that emits the
same Software Graph node kinds, relationship kinds, stable IDs, diagnostics,
and query behavior as the JavaScript/TypeScript and Python frontends.

No Go toolchain is required to build the graph — Ontoly parses `.go` source
directly.

## Packages

| Layer | Package |
| ----- | ------- |
| Parser | `@0xsarwagya/ontoly-parser-go` |
| Language model | `@0xsarwagya/ontoly-go` |
| Semantic + framework registry | `@0xsarwagya/ontoly-semantic-go` |

## Source files

The frontend discovers:

- `.go`

Go graph symbols use `language: "go"`. Test files (`_test.go`) are indexed
and marked as tests; they participate in the graph but do not gate coverage.

## Modules and packages

Go's package system maps naturally to graph modules:

- module nodes correspond to Go packages
- imports become `IMPORTS` edges to a package node named by the import path
- import paths under a `go.mod` module path resolve to the repository's own
  packages, also with several `go.mod` files in one repository

## Structs, interfaces, functions, methods

The Go frontend emits:

- package nodes
- struct nodes (with fields, tags, `EMBEDS` edges for embedded types)
- interface nodes (with `IMPLEMENTS` edges for structs that satisfy them)
- function nodes (with receiver types where present)
- method nodes bound to their receiver
- constant, variable, and type-alias nodes
- `exported` flags derived from Go's capitalization convention
- call edges (`CALLS`) for statically resolvable calls, within a package and
  across packages

## Calls

A call gets an edge when the source says which function or method it reaches:

- `pkg.Func()` resolves through the file's imports, with aliases and dot
  imports, to the package that declares it.
- `value.Method()` resolves through the static type of `value`: parameters,
  receivers, variables, struct fields, call results, range elements, type
  assertions, type switches and embedded types, in any package of the
  repository.
- Calls in a package-level initializer belong to the file.

These calls get no edge:

- **Interface methods.** The implementation is not certain.
- **Values of unknown type**, such as the result of a third-party function or a
  value whose type is a type parameter.
- **Functions declared more than once** under different build tags. A type
  declared once per build tag keeps its methods and the fields its declarations
  share.
- **Functions held in a variable, parameter or field.**
- **Third-party and standard library calls.**

Calls that surely reach repository code without an edge, such as interface
methods declared in the repository, are listed as unresolved in the file's
`metadata.callSites`, which `ontoly coverage` adds up. Calls that may reach it,
such as `closer.Close()` on an `io.Closer` when the repository declares a `Close`
method, are listed there as possible and are not counted.

## Configuration

Ontoly reads:

- `go.mod` — module path, Go version, dependencies
- `go.sum` — dependency hashes for provenance
- workspace files (`go.work`) — multi-module workspaces are treated as one
  graph roll-up

Discovered dependencies feed framework detection (Gin, Echo, Fiber, Chi,
gRPC, GORM) through the same registry contract as JS/TS and Python.

## Frameworks

The default Go registry ships 6 analyzers. See the
[Framework Matrix](framework-matrix.md) for the full list of facts each
analyzer emits.

- **Gin** — routes, groups, middleware, handler bindings.
- **Echo** — routes, groups, middleware, handler bindings.
- **Fiber** — routes, groups, middleware, handler bindings.
- **Chi** — routes, mounts, middleware, handler bindings.
- **gRPC** — service definitions, method signatures, streams, interceptors.
- **GORM** — model structs, tags, associations, migrations, hooks.

Route paths include the prefixes of their groups. Ontoly follows a router
through nested groups, Chi `Route` and `Mount`, Fiber `Mount`, variables, struct
fields, and functions that take or return one. A function called with two groups
registers its routes under both, and the routers a function makes for its callers
are told apart.

When part of a path is only known at run time, the route keeps the part that is
known, and its metadata names the rest in braces:

- `router.Group(config.RootPath).GET("/users", list)` is `GET:/users` with
  `metadata.unresolvedPrefix` `{config.RootPath}`.
- `router.GET("/files/"+name, show)` is `GET:/files/` with
  `metadata.unresolvedSuffix` `{name}`: everything from the first unknown part on.
- `router.GET(entry.path, show)` makes no route, as nothing of its path is known.
  `ontoly coverage` counts it as a missed route.

A call such as `server.GET("/users", list)` to a method of the repository is a
route when the method's type holds or embeds a router and the path is empty or starts
with `/`. The call gives the route's method, path and handler; without an argument
that can be a handler, the route has no `HANDLES` edge. The router's prefix is added when the method's body
passes the path unchanged to one router whose prefix is known; otherwise
`metadata.unresolvedPrefix` names the object, here `{server}`. The registrations
in the body that use the caller's path are not routes themselves.

Constants, `path.Join` and `fmt.Sprintf` with known text are read. These are only
known at run time:

- a variable that is assigned twice, or only under a condition
- a variable whose address is taken, such as a flag
- a field that several objects set, that has a struct tag, or whose struct is
  passed to code outside the repository, such as a decoder
- a parameter without a caller in the repository

If a route with an unknown part would share its name with another route, its name
is the whole path in braces, such as `GET:{config.RootPath}/users` or
`GET:{/files/{name}}`, which no real path equals. Test files do not add prefixes to
production routes.

Known limits:

- A path or prefix with more than 1,024 possible values counts as unknown.
- A router function that is called again only for `chi.Walk` also gives its routes
  without the prefix of its mount.
- A type that stores routes in a list and registers them later gives no routes, and
  coverage counts one missed line for all of them.
- A type that holds its router only in a field of a generic type gives no routes.
- A wrapper gives its routes an unknown prefix when it adds a prefix of its own, has
  its own `Group()` method, or is created on several groups.
- A `doc.go` that declares `package documentation` next to a package of another
  name can hide that package from the calls into it.

Each analyzer registers deterministic facts through
[Framework Analyzer API](framework-analyzer-api.md).

## Determinism

Go sources are sorted before analysis. Package IDs, symbol IDs, source
spans, and evidence are stable across builds. An identical repository
produces the same graph hash every time.

## Static boundaries

Ontoly resolves imports that are statically present in source. Build tags,
`go:generate` directives, plugin loading (`plugin.Open`), reflection-heavy
code, and `unsafe` pointer plays cannot always be proven and are surfaced
as unresolved or low-confidence facts — never guessed.

Generics are supported at the declaration level — a `func F[T any]` and its
type parameters are modelled, and instantiations are recorded when they are
statically resolvable.
