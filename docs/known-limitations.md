# Known Limitations

Ontoly is intentionally conservative. Deterministic graph facts beat
speculative ones. This page enumerates what Ontoly does not do so you know
where the graph ends.

## Language support

- **JavaScript, TypeScript, Python, and Go** are supported by first-class
  frontends. Every frontend produces the same node kinds, relationship kinds,
  stable IDs, and query behavior.
- **OpenAPI** ships as an experimental parser (`@0xsarwagya/ontoly-parser-openapi`)
  that emits schema-driven facts.
- **Prisma, Drizzle, tRPC, GraphQL SDL, and SQL** — Prisma and Drizzle ship
  as JS/TS analyzers. GraphQL SDL parsing and SQL schema parsing
  remain roadmap work.
- Runtime-generated module names, computed CommonJS exports, dynamically
  constructed import specifiers, and metaprogrammed decorators are not
  resolvable statically and are surfaced as low-confidence facts or
  diagnostics.
- Cross-language relationships (a Python service that calls a Go service
  over HTTP, or a TypeScript client that imports a Python-declared schema)
  are not modelled automatically — each language frontend produces its own
  subgraph.

## Unresolved calls

- A call without a `CALLS` edge is missing from callers, dependents, impact and
  traces. Common causes are a Go call into another package, a TypeScript call
  that stops at a workspace package, and a receiver of unknown type.
- `query callers`, `query dependents`, `query related`, `query impact`,
  `inspect`, `impact` and their MCP counterparts report the unresolved calls
  that share the target's name. The match is by name, so common names such as
  `get` match calls to other functions too. So do calls into a dependency or the
  standard library that cannot be told apart from repository code: a TypeScript
  package or global without installed types, a Go package whose name differs from
  its import path (`redis` from `go-redis`), and a Python module that shares its
  name with a repository file or directory.
- Only direct calls to the target are checked, not calls to its callers. Import
  aliases (`import { load as read }`), functions passed as values and
  reflection leave no name to match, so an empty result never proves that a
  function is unused.
- Some calls are never read, so they are neither edges nor unresolved: those in
  Go package-level `var` initializers, in Python decorator arguments, default
  arguments and class bodies, and in TypeScript enum initializers and default
  parameters.
- Two more kinds of call are left out without a report: those to a Python package
  that `package-dir` maps to another directory name, and those on a variable that
  reuses an import's name in a block outside any function.

## Framework support

- Every shipped framework analyzer performs complete semantic extraction —
  the placeholder-analyzer tier was removed in v1.1.0-alpha.2. See the
  [Framework Matrix](framework-matrix.md) for the full list.
- Analyzers report deterministic evidence only. Unsupported framework
  behavior produces diagnostics or lowers coverage instead of guessed graph
  facts.
- Dynamic runtime wiring (e.g. plugins registered at boot from environment
  variables) is out of reach for static analysis and is reported as
  unresolved.

## Graph artifacts

- Canonical JSON is the only supported serialization format. Binary formats
  are intentionally out of scope until the Software Graph specification is
  stable.
- The `.ontoly` cache directory and the `ontoly-output/` bundle are both
  fully deterministic — same source in, same bytes out.
- Large validation outputs (Validation Lab, benchmarks) are release evidence,
  not a substitute for source analysis.

## Agent skills

- Skills teach workflow only. Ontoly does not run LLMs; a skill orchestrates
  an agent to query Ontoly for evidence and reason with that evidence.
- Skills must use Ontoly MCP or graph artifacts for understanding.
- Skills should inspect source files only when Ontoly cannot answer with
  evidence.
- LLM-facing usage requires [LLM Enhancement](llm-enhancement.md); Ontoly
  does not provide LLM reasoning itself.

## Not goals

- Not a chat interface, coding agent, or copilot.
- Not vector search or embeddings.
- Not a hosted service.
- Not a code generator by default.
- Not a replacement for TypeScript, ESLint, pytest, `go vet`, or any test
  suite.

Plugins may build AI-facing tools, SDK generators, docs, diagrams, or
reports on top of the graph. The compiler itself remains deterministic and
AI-free.
