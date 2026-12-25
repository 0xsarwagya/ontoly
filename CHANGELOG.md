# Changelog

All notable Ontoly changes are tracked here.

## Unreleased

### Changed

- **Read commands no longer build a missing graph.** `ontoly query`, `search`, `impact` and every other command that reads a graph compiled the whole repository in memory when there was none, which took over 6 minutes on a 13,662-file monorepo and then crashed. They now fail at once with `ONTOLY2002`, exit code 1 and the `ontoly build` command to run; a graph that cannot be read gives `ONTOLY2003`. `ontoly mcp` still builds one at start, as documented. `coverage`, `semantics`, `history` and `enhancer` find the graph `ontoly build` wrote even when `--output` sends their own artifacts elsewhere.
- **Errors are JSON with `--json`.** A failed command also prints `{"error": {"code", "message", "suggestion", "docs"}}` on stdout. The text on stderr is unchanged.

### Fixed

- **Go calls into other packages have `CALLS` edges.** No Go call edge crossed a directory, so `ontoly query callers` missed every caller in another package. `pkg.Func` now resolves through the file's imports and the repository's `go.mod` files, and `value.Method` through the static type of the value, in any package. On Woodpecker 1,766 of 6,363 Go call edges now cross a directory, and on Argo CD 18,004 of 37,153. Calls through an interface, on a value of unknown type or to a third-party package still get no edge.
  - A method call is no longer linked to the only method of that name in the package without knowing the receiver's type, which linked `t.Run` in tests to `ArgoCDServer.Run`. Interface method calls now count as unresolved in `metadata.callSites`, and type conversions such as `pkg.Type(x)` no longer count as calls.
  - Calls in package-level initializers are now recorded and belong to the file.
- **Go routes include the prefix of their group.** Gin, Echo, Fiber and Chi routes had only the path of the last call, so `POST /api/hook` was in the graph as `POST /hook`, and routes with an empty path were missing. Prefixes now follow nested groups, mounts, fields, and groups passed to or returned from functions. When part of a path is only known at run time, `metadata.unresolvedPrefix` or `metadata.unresolvedSuffix` on the route names it. Route ids change with the path. A call to a repository method that wraps a router is the route. A registration whose whole path is only known at run time makes no route and counts as missed in `ontoly coverage`.
- **Long call chains in Go no longer crash the build.** A chain of several thousand calls, or code nested as deep, as generators write it, overflowed the stack.
- The Go semantic model is now `1.2.0` and the Go frontend cache `1.5.0`, so the first build after upgrading analyzes Go files again.
- **TypeScript calls into workspace packages reach the function.** A package in the repository was treated as third-party whenever its entry pointed at build output that did not exist, so calls through `import { x } from "@acme/shared"` stopped at `pkg:@acme/shared` and `ontoly query callers` found none. The analyzer now maps a workspace package's `exports`, `source`, `types`, `module` or `main` to the source file it is built from, and the compiler follows the same path, so named, namespace and subpath imports, nested barrels, inherited methods and injected classes resolve to their declarations. On Novu (13,662 files), calls that stop at a `@novu/*` package went from 1,837 to 115. `IMPORTS` edges still point at the package, whose import node now also has `targetFile`. Only members that `pnpm-workspace.yaml` or `workspaces` lists count, never a Node builtin or a dependency whose declared version, path or alias means something else, or does not say (`latest`), or a name that the root overrides with something else. A call stays on the package when its export conditions lead to different files or two members share its name. The TypeScript frontend cache is now `1.8.0`, so the first build after upgrading analyzes TypeScript files again.
- **FastAPI routes on controller classes are in the graph, with full paths.** Only decorated functions became routes, so an app that declares its routes on class methods lost most of them, and `ontoly coverage` still reported 100%. Methods now count too, and each path joins the prefixes of `APIRouter`, `include_router` and `mount`, nested ones included. A path whose prefix is not certain keeps its certain end and is marked `isPathPartial`. A route's id changes when its path gains a prefix. `@mock.patch("...")` no longer counts as a route. A bare `@get("/items")` or `@patch()` counts only when it comes from an app, a router or a framework that offers one, such as Litestar. On Mealie, routes go from 28 to all 294 in source.
- **Route coverage counts what the source declares.** A FastAPI route declaration that has no `Route` node now lowers the `Routes` figure and is listed as `file:line decorator`.
- **Large Python projects give the same graph on every build.** In projects with many files, some assignments were read as `name = name`, depending on memory use, so an `__all__` list could be lost.
- **Python calls resolve through star re-exports and types.** `ontoly query callers` missed calls through `from .urls import *`, typed parameters and attributes, properties, awaited calls, inferred returns and methods inherited from generic bases. These now have `CALLS` edges when exactly one target is certain; an uncertain target still gets none. Edges to a module-level function that a local name shadows are gone. The Python frontend cache is bumped, so the first build after upgrading analyzes Python files again.
- **Large repositories build without extra settings.** `ontoly build .` ran out of memory on a 13,652-file monorepo with Node's default heap. A build no longer keeps the TypeScript program in memory after analysis, and hashes the graph without first turning it into one string. It also runs in a thread that may use up to three quarters of the machine's memory, instead of Node's default limit, and reports `ONTOLY4003` when that is not enough. A heap limit set with `NODE_OPTIONS` is left as it is. The graph is unchanged.
- **An ambiguous name lists ten candidates, not all of them.** `ontoly query callers Create` printed 257 KB of ids on a large repository. Commands and MCP tools now give the ten most likely, the total and how to narrow the name. The most likely are exact names first, then source before tests, then the most connected. JSON output adds `candidateCount`.
- **Queries on large graphs use less CPU, with the same results.** Query indexes are built only when read, free-text matching normalizes only nodes that can match, large artifacts are decoded in one step, and `impact` on an exact id or name skips the semantic index. `stats` and `architecture` no longer slow down with the square of the graph size.
- **Query results say when callers may be missing.** `ontoly query callers` printed a partial list, or "No callers found", without a word about calls that have no edge, and `ontoly impact` claimed 0.95 confidence on the same graph. `query callers`, `query dependents`, `query related`, `query impact`, `inspect`, `impact` and their MCP counterparts now report the unresolved calls named like the target, with up to 20 locations, source files before tests. An empty result says that it does not prove the function unused.
  - JSON gains `unresolvedCalls` (`name`, `total`, `inTests`, `sites`, `warning`) for functions and methods; `impact` has it in `statistics`, with a `CAPABILITY_UNRESOLVED_CALLS` diagnostic. No existing field changed. Impact and call-hierarchy confidence is scaled by the estimated share of callers the graph holds.
  - Dead-code results mark candidates that share a name with an unresolved call: `statistics.possiblyCalled` in `DeadCode`, `unresolvedCallCount` in MCP `FindDeadCode` and `FindUnusedFeature`.
  - Frontends now also keep calls whose target is unknown when the repository declares the called name, as `callSites.possible` on the file's node. Calls that can be traced to a dependency or the standard library are left out, and coverage does not count `possible` calls.
  - A Go import path ending in a major version, such as `github.com/acme/forge/v2`, is now read as package `forge` instead of `v2`.
  - A TypeScript call that stops at a workspace package (`pkg:@scope/name`) counts as unresolved in coverage when the repository declares its name, so `Calls: TS/JS` can drop in monorepos.
  - The TypeScript, Python and Go frontend caches are bumped, so the first build after upgrading analyzes source files again.
- **A build that runs out of memory says so even when V8 aborts.** V8 could abort the process before Ontoly reported `ONTOLY4003`, which ended the command with only a native stack trace and exit code 134 and, for `--remote`, left the temporary checkout. The build thread now runs in a process of its own, so the command outlives such a crash and reports `ONTOLY4003` with exit code 1, below Node's own output. Any other abort of the build by Node.js gets the same code, and the message says that lack of memory is the usual cause, not the certain one. A build with a heap limit from `NODE_OPTIONS` still runs in one process, where such a crash ends it.
- **Go test files no longer lower coverage.** `_test.go` files counted as source, so a table-driven `r.GET(tc.path, h)` was a missed route in `ontoly coverage`. They are now test files everywhere: left out of coverage, ranked below source in search and marked `(test)` in query results.
- **A build gives the same graph from any folder.** `ontoly build /path/to/project` loaded the `@types` packages of the folder it was started in instead of the project's, which changed `callSites.possible` and the graph hash. The TypeScript frontend cache is now `1.9.0`, so the first build after upgrading analyzes TypeScript files again.
- **An incomplete graph file gives `ONTOLY2003`.** A `SoftwareGraph.json` without `metadata`, `diagnostics` or `indexes` failed with `ONTOLY0000 Cannot read properties of undefined`. This covers every command that reads the built graph, and `ontoly diff`.

## 1.4.1

### Fixed

- **One edge to a missing node no longer fails the whole build.** `ontoly build` refused to write any graph when a relationship pointed at a node that was never created, so Next.js apps with a root `middleware.ts` and Drizzle schemas built nothing ("Built 0 nodes") while read commands rebuilt the graph in memory on every run. The graph builder now drops such relationships and records one `GRAPH_DANGLING_RELATIONSHIPS_DROPPED` warning with the count and up to 5 examples. Next.js and Nuxt global middleware no longer point at a `route:ALL:/` that no analyzer declares, and Drizzle tables no longer reference a variable id. A 231-file Next.js console and an 8,507-file Payload monorepo now build (3,032 and 69,451 nodes).
- **`ontoly impact` no longer stops at a busy function.** When any node in the walk had more than 32 dependency edges, the traversal kept one edge and stopped, so a helper with 150 callers reported "1 dependent node". A node over the per-node edge cap now marks the result partial and the walk goes on until the node, edge, depth or time budget runs out. `directDependents` and the summary now count every node with a dependency edge into the target, whatever the budget.
- **`ontoly mcp` now speaks MCP.** The server only read its own `{capability, input}` line format, so Claude Code, Cursor and other MCP clients could not connect to it. It now answers JSON-RPC 2.0 `initialize`, `ping`, `tools/list` and `tools/call` on stdio, with each capability as a tool, and still accepts the line format. The MCP guide shows how to add it to an agent.
- **Python and Go routes are in the graph.** The FastAPI, Gin, Echo, Fiber and Chi analyzers found routes but the graph never received them, so `ontoly search`, `trace` and request tracing saw no HTTP routes in Python or Go code. Each route is now a `Route` node with the same id shape as TypeScript routes (`route:GET:/users`), exposed by its file, mounted by the function that registers it, registered in its framework, and bound by `HANDLES` to its handler: the decorated function in Python, and in Go the function or method the last argument names. A Go call counts as a route only when it registers a path starting with `/` and a handler, so header reads such as `r.Header.Get("Authorization")` no longer pass for Gin routes. The Python and Go frontend cache versions are bumped, so the first build after upgrading re-analyzes those files.

## 1.4.0

### Added

- **`--json` output names the Ontoly version and schema that produced it.** No output carried a version, so a consumer could not tell when a shape changed. Every object printed with `--json` or `--format json`, and every `ontoly mcp` response, now adds `ontolyVersion` (the CLI version) and `schemaVersion` (`1.0.0`). Additive changes keep the schema's major version; breaking changes bump it. No existing field moved or changed. `ontoly skills validate --global --json` and `ontoly mcp --list` print arrays and stay unversioned. See "JSON Output" in `docs/cli.md`.
- **`ontoly coverage` measures call resolution per language.** It reported 94% trustworthy on a large NestJS service while 12% of its called methods had no incoming call, because no metric looked at call sites. `Calls: TS/JS`, `Calls: Python` and `Calls: Go` now count the call sites whose callee is in the repository and how many have a `CALLS` edge; they use the same pass/warn/fail thresholds as the other areas and feed the summary. `missingEntities` lists up to 20 unresolved sites as `file:line callee`, and `metadata.unresolved` gives the full count. On that service, 57,259 of 57,517 TypeScript call sites resolve; most of the 258 misses call through a barrel re-export or an object-literal method. On a 72-file Python SDK, 1,278 of 1,280 resolve.
  - A call site counts when its callee is rooted at `this`/`super` or `self`/`cls`, or is named from a declaration or import in the repository; in Go, a function or method of the same package, or a package under the `go.mod` module path. Built-ins, globals, third-party packages, callables passed in through a property, parameter or attribute, and constructor calls are left out.
  - Frontends store each file's counts on its node under `metadata.callSites`, which search and the semantic index skip. Go calls into other repository packages still get no edge, so they count as unresolved.
  - The TypeScript frontend cache is now `1.4.0`, the Python frontend cache `1.3.0`, and the Go semantic model and frontend cache `1.1.0`, so the first build after upgrading analyzes source files again.
- **`ontoly doctor` reports languages and a support grade.** It counted every file and expected a `package.json`, so a Python or Go repository failed with "No package.json found" and was told to add one. Doctor now counts source files per language, finds each language's manifest, and grades the repository `supported`, `partial` or `none`. `--json` gains `languages` (`language`, `files`, `isSupported`, `manifest`) and `support` beside `checks` and `recommendations`; the human output prints one line per language and the grade.
  - A missing `package.json` fails only when there are JavaScript or TypeScript sources and no `package.json`, `tsconfig.json` or `jsconfig.json`.
  - Java, Kotlin, Scala, C#, C, C++, Rust, Ruby, PHP, Swift and Dart files are counted as unsupported; config, markup and data files are ignored.
  - `doctorRepository(root, sourceLanguages)` now takes the language table and returns `{ checks, languages, support }`.
- **Read commands say when the graph is stale.** `search`, `find`, `locate`, `query`, `inspect`, `trace`, `evidence`, `impact`, `explain`, `request-trace` and `coverage` answered from an old graph without a word after a source changed. `ontoly build` now writes `sources.json` next to the graph (each file's sha256, size and mtime, plus Git HEAD) and a `sources` fingerprint into `manifest.json` (2.1.0); the graph hash is unchanged. Read commands compare it with the work tree, hashing only files whose size or mtime moved, and print one warning on stderr with the count of changed, added and removed files. `--json` output gains `graphFreshness` (`isStale`, `changedFiles`, `addedFiles`, `removedFiles`, `formatVersion`, `isFormatCurrent`, `builtAtCommit`). `ontoly mcp` warns once at startup and adds the same `graphFreshness` to every response, checked again for each request so that edits made while the server runs show up. A graph in another format (such as 1.0.0, which has no `CALLS` edges) or without `sources.json` gets a warning too, and `ontoly doctor` adds a `graph freshness` check.
- **`ontoly doctor` reports install and skills drift.** Doctor never noticed that another `ontoly` on `PATH` ran a different version, or that installed skills needed a newer CLI. Two warning checks now do: `ontoly installs` lists every `ontoly` on `PATH` with its version, read from the installed package's `package.json` (a shim is asked with `--version`), and recommends the `npm i -g` command that aligns each one; `ontoly skills` runs the `ontoly skills validate --global` validation when a user-level skills directory exists. Checks gain an optional `severity: "warning"`; a failed warning check does not change the exit code.

### Fixed

- **`ontoly semantics inspect <query>` reads the query, not a root.** Without `--root`, the query was taken as the repository root, so the documented `ontoly semantics inspect "sleep duration thresholds" --json` failed with ONTOLY5302. `inspect` now reads its root from `--root` or the current directory; `build` and `validate` still take the root as their argument.
- **Python calls through instance attributes have `CALLS` edges.** `self._endpoint.request()` resolved to nothing, even when `__init__` declared `endpoint: TokenEndpoint`. An attribute's class now comes from its annotation (`self.x: T = ...` or a class-level `x: T`); without one, every assignment must name the same class, through an annotated parameter (`self.x = param`) or a constructor call (`self.x = T(...)`). On a 72-file SDK, 217 more calls resolve, and methods called through `self.<field>` with no incoming call went from 13 of 18 to 1, a call on a built-in `set`.
  - `Optional[T]`, `T | None`, `Union[T, None]`, string annotations and generic arguments name `T`, and chains such as `self.config.http.get()` resolve link by link.
  - Methods and attributes are found on base classes while each class has a single base, for `self.method()` too.
  - An attribute whose type is unknown, third-party or conflicting, or that is bound by tuple unpacking, still gets no edge.
  - The Python semantic model and the Python frontend cache are now `1.2.0`, so the first build after upgrading parses Python files again.
- **TypeScript calls made inside callbacks have `CALLS` edges.** The walker stopped at every nested function, so calls in `run: async () => …`, `cache.get(key, () => …)` or `ids.map((id) => …)` were dropped. Anonymous callbacks now belong to the enclosing owner; declared functions, methods and classes still own their own calls. On a large NestJS service, called methods with no incoming call went from 255 of 2,096 (12%) to 41 (2%).
  - Constructors, get/set accessors, property initializers and static blocks attribute their calls to the class.
  - The TypeScript frontend cache is now `1.3.0`, so the first build after upgrading analyzes TypeScript files again.
- **TypeScript calls on typed receivers have `CALLS` edges.** Only `this`/`super` chains and variables built with `new` gave a receiver its class, so `controller.ingest(body)` on a typed parameter, `ledger.close()` on a typed local or `ledger.open()` on a constructor parameter resolved to nothing. Every property-access call now resolves through the type checker, `this.run()` no longer lands on a module-level `run` of the same name, and calls inside decorator arguments belong to the decorated method or class. On the same NestJS service, called methods with no incoming call went from 41 of 2,096 to 10; the rest are interface dispatch and name collisions.
- **Test files no longer crowd search, evidence and coverage.** Entities from spec and test files got a ranking bonus, so on a large NestJS service they held 10 of the 50 top-10 `evidence` slots for five everyday queries, and 26 of 35 controller coverage gaps. `search`, `find`, `locate` and `evidence` now take 80 points off an entity from a test file unless the query asks for tests (`test`, `spec`, `e2e`, or a name like `device.service.spec.ts`), so a source entity wins a tie or near tie. `coverage` leaves test files out and prints how many. On that service the top-10s now hold 4 test entities and the controller gaps fall to 9. Test files stay in the graph: `impact`, `query callers` and `trace` still show them, and `query` marks them `(test)`.
  - `ontoly.config` gains `testPaths` for tests the built-in names miss, such as `["qa"]`, matched like `exclude`. On that service it took the test entities in those top-10s from 10 to 3, and coverage left out 1,043 files.
  - A node without a file that only test code touches, such as an environment variable only a QA script reads, is left out of coverage too.
  - The coverage report gains `excludedTestFileCount`. The semantic index is now `1.1.0` (entries gain `isTest`), so an older index is rebuilt from the graph on first read. The graph is unchanged unless `testPaths` is set.
  - On Ontoly's own repository the search corpus scores the same (Top-1 0.484, Top-5 0.493, no question changed status), with test entities in its top 5s down from 200 to 86.
- **TypeScript calls through barrel re-exports have `CALLS` edges.** `import { parseAuthHeader } from '../utils'` bound the name to the barrel's module whenever `utils/index.ts` only re-exported it, so the call landed on the barrel instead of the function. Named imports now follow `export { x } from`, `export *` and `import { x } …; export { x }` to the declaring function, method or class, up to 8 hops. On the same NestJS service, 64,134 of 64,238 call sites resolve with the first two forms and the third resolves 15 more; the bare calls left go to a missing file or a `const` alias.
  - A name that two `export *` sources declare, a chain that leaves the analyzed files (such as `export * from 'pkg'`) or one longer than 8 hops still binds to the barrel's module.
  - The TypeScript frontend cache is now `1.5.0`, so the first build after upgrading analyzes TypeScript files again.
- **Search ranks an exact identifier first.** A method is named `Class.method`, so searching its bare name never counted as exact, and fuzzy matches with larger boosts came first: `ontoly search createProjectWithTenant` ranked `SignalsTenantService.createProjectWithTenant` 3rd, behind `createProject` and `SaasAuthService`. When the query is one identifier or a dotted name such as `Class.method`, entries with exactly that name now come before every other match, case-sensitive matches before case-insensitive ones, each group in score order. A member's bare name counts, as in `ontoly query`. On a large NestJS service, of 403 sampled identifiers, the exact name ranked first for 288 with `search`, 283 with `locate` and 307 with `evidence`; it now does for all 403.
  - `search`, `find`, `locate` and the MCP search tools share this ranking. `evidence` seeds its pack with the exact-named nodes that `locate` returns, so it follows the same order.
  - Exact names the inverted index skips, such as stop words or names in a full term bucket, are looked up directly, and an exact match is kept even when its score is 0. Its confidence is calibrated like other exact matches.
  - Queries of more than one word rank as before, and the semantic index is unchanged. `hasExactName(entry, query)` is exported from `@0xsarwagya/ontoly-core`.

### Changed

- **Build artifacts take half the disk.** A build kept the graph several times over: `SoftwareGraph.json` in `ontoly-output`, the same file in the compiler cache, `indexes.json` (already inside the graph), node and relationship files split by type, full node and edge records in every report, and `nodes/all.json` and `relationships/all.json` left behind by 1.x builds. The TypeScript semantic model was stored twice too: indented in `semantic-model.json` and again in the cache's `products.json`. On a 5,248-file NestJS service, `ontoly-output` and `.ontoly` together went from 999 MiB to 456 MiB; query output is unchanged, `ontoly search` took 1.47 s against 1.45 s, MCP requests took as long as before, and a warm build is no slower because it reads the shared files instead of rewriting them.
  - `SoftwareGraph.json` and `semantic-model.json` are hard links to the compiler cache's copies when the bytes match (a copy where links are unsupported). Both are written atomically, and `semantic-model.json` is compact JSON, as `ontoly analyze` now writes it too.
  - The bundle no longer writes `indexes.json`, `nodes/by-type/` or `relationships/by-type/`; reports list `nodeIds` and `edgeIds` (and `frameworkIds`, `packageIds` and the like) instead of records, which are in `SoftwareGraph.json`. Each build deletes files that the previous `manifest.json` listed and that it no longer writes, plus the 1.x `all.json` files, and nothing else. `manifest.json` is now `3.0.0`. `--output .ontoly` no longer writes `indexes.json`.
  - The compiler cache keeps one file per product under `products/`, with each file's sha256 in `productDigests`. It is now `4.0.0`, so the first build after upgrading rebuilds it, reports the old cache as incompatible and removes `products.json`. `loadCompilerProductsWithDigests` and `getCompilerProductPath` replace `loadCompilerProducts` and `loadCompilerProductsWithDigest`.

## 1.3.6

### Fixed

- **Python graphs have a call graph and file-to-file imports.** Every Python call was dropped, so a Python repository's graph had no `CALLS` edges. Every import pointed at a global package node, so `from .models import User` merged with any third-party `models`. Imports now point at the imported file when it is in the repository, including relative imports and `src/` layouts; package nodes are kept for third-party modules. Calls resolve to functions and methods in the same file, through `self` and `cls`, and through imported names and modules. A call that cannot be resolved gets no edge.
  - Imports and definitions inside `try`, `if` (such as `if TYPE_CHECKING:`), `with` and other blocks, and imports inside function bodies, are no longer dropped.
  - `EXTENDS` points at the base class declared in the repository instead of a name-only class node.
  - `from . import x` records `x` as an imported name instead of as the module.
- **Commands that only read a graph start without the TypeScript compiler.** The CLI loaded `typescript` on every run, about 170 ms and 75 MB, though only building and analyzing sources need it. It now loads it in those commands only. On a 3,148-file repository:
  - `ontoly --version`: 0.25 s and 132 MB → 0.06 s and 59 MB;
  - `ontoly search`: 1.12 s and 559 MB → 0.91 s and 458 MB;
  - `ontoly query callers`: 0.67 s and 517 MB → 0.50 s and 436 MB.

  `defaultCompilerPasses()` in the library API is unchanged.
- **The same commit builds the same graph on every machine.** Three things made the graph hash, ids and order depend on where it was built:
  - Ordering used `localeCompare`, which follows the machine's locale: under `da_DK`, `aa` sorts after `z`. Every sort that feeds output or a hash now uses `compareCodeUnits` from `@0xsarwagya/ontoly-core`, which orders by UTF-16 code unit.
  - `deterministicHash` included the absolute checkout path, through `repository.root` and the Workspace node's `metadata.root`. The graph and semantic index hashes now leave `root` out. The Workspace node, the History and Semantics artifacts, and the enhancer references to the graph and the semantic index no longer carry `root`, so enhancer artifact hashes don't depend on it either. `repository.root` is still written to the graph and the semantic index.
  - Ids and hashes from `stableHash` were 32-bit, so on a graph with 94,000 edges about one build in five lost an edge whose id collided with another's. `stableHash` is now FNV-1a 64 and returns 16 hex characters. Source digests labelled `sha256:` were the same 32-bit hash; they are now real sha256 digests.

  Edge ids, diagnostic ids, every other id built with `stableHash`, and every hash change, so graphs from earlier versions don't compare with new ones. Node ids built from a file and name, such as `fn:src/index.ts:main`, keep their value. The Software Graph version is now `2.0.0` and the compiler cache version `3.0.0`, so the first build after upgrading rebuilds the cache. Enhancer manifests should declare `"supportedGraphVersion": "2.0.0"`.

## 1.3.5

### Fixed

- **Queries read the graph `ontoly build` wrote.** `ontoly build` writes its artifacts to `ontoly-output` by default, but `search`, `query`, `impact`, `trace`, `explain`, `mcp`, `semantic` and `frameworks` looked in `.ontoly`. So every command silently rebuilt the whole graph and its semantic index in memory. They now read the directory holding the newest Software Graph, and `--output` still wins. On a 3,148-file NestJS repository, `ontoly search` went from 49.3 s and 2.5 GB to 3.3 s, and `stats` takes 1.0 s. When no graph is found, the command says so before building one in memory.
- **`ontoly doctor` finds the graph in `ontoly-output`** and no longer recommends a build that already happened.
- **`ontoly skills validate --global` validates the skills your agent loads.** Before, the command only looked in the project's `skills/` or `.agents/skills/` folder, so skills installed with `npx skills add -g` could not be validated. `--global` checks `~/.claude/skills`, `~/.agents/skills` and `~/.codex/skills`, follows linked skill folders, and prints one result per folder.
  - Only skills with `ontoly.*` metadata are validated. Other skills in an installed folder, including a project's `.agents/skills/`, are ignored instead of failing validation.
  - A skill whose `ontoly.min.version` is newer than the running CLI fails validation.
- **`ontoly skills validate` and `ontoly skills doctor` no longer create `validation/skills/` in the current directory.** Reports are written only with `--output <dir>`. `pnpm skills:validate` passes `--output validation/skills`, so the repository's tracked reports are still refreshed.
- **Artifacts no longer have to fit in one string.** Large JSON artifacts are now streamed to disk as compact JSON, member by member: the graph, semantic index, indexes, node, relationship and community files, reports, and the compiler cache. Before, each was built as one indented string first, which threw `Invalid string length` once it passed V8's maximum string length, about 512 MB. Output is byte-identical to `JSON.stringify`, and `manifest.json`, `metadata.json` and `statistics.json` stay indented.
  - `graph.json` is now a hard link to `SoftwareGraph.json` (a copy where links are unsupported), not a second copy.
  - Loading the semantic index reuses the graph the command already holds instead of parsing it again.

  On the same 3,148-file repository:
  - full build: peak memory 4.24 GB → 2.98 GB, bundle 720 MB → 494 MB, 54.9 s → 50.5 s;
  - `ontoly search`: 1.59 GB → 0.85 GB.
- **Query targets match exact names before free text.** `ontoly query`, `trace`, `inspect`, `impact` and `request-trace` now resolve a target in tiers: the exact node id, then an exact name, then free text (`impact` and the other capabilities use semantic ranking at that last step). An exact name is qualified (`Class.method`, a file path, `POST /path`) or bare (a function, the method in `Class.method`, a route path). Before, a bare method name such as `backfillLastNight` never matched its `Class.method` node, so the first free-text match won, even a function in another file that never mentions the method.
  - When several nodes match at the best tier, the CLI fails with `ONTOLY1003` and capabilities report `CAPABILITY_AMBIGUOUS_TARGET`, both listing the candidate ids. Before, the CLI used the first match, and `impact` could pick an unrelated node by semantic rank.
  - An Import or Export statement no longer wins over the declaration it names, so `ontoly query callers` on an exported function reports the function's callers instead of nothing. The Class, Service and Provider nodes of one declaration still resolve to one node.
- **`ontoly request-trace` accepts `POST /path`, `POST:/path` and `/path`.** The method is case-insensitive, and `/path` resolves when one route has that path. A path shared by several routes lists them, and `GET /path` no longer falls back to free text, which could match a route with another method.

- **The semantic index is built once per graph, and 3.6 times faster.** `ontoly mcp` rebuilt it from scratch on every search and capability request, and so did every capability engine: about 22 s per request on a 3,148-file repository. Each graph now builds or loads its index once and reuses it, and `ontoly mcp` loads the persisted index when it starts. Tokenizing is cached while an index is built or a query is ranked, so on the same repository:
  - building the index: 26.2 s → 7.2 s, with byte-identical output;
  - `ontoly search`: 1.7 s → 0.4 s of ranking, 3.4 s → 1.8 s end to end;
  - MCP searches and capabilities: 0.3 to 0.5 s each.

- **Warm builds are 27% faster, with byte-identical output.** On a 3,148-file repository, an unchanged `ontoly build .` went from 17.2 s to 12.5 s:
  - a cache hit no longer rewrites and rehashes the compiler snapshot it has just verified, about 130 MB;
  - splitting nodes and relationships by type copied each group once per element, a quadratic pass that took 0.9 s on 72,000 relationships;
  - `stableStringify`, behind every graph and index hash, sorts each object shape's keys once;
  - building the semantic index checks alias noise only until it has the 20 aliases it keeps, and stops sorting terms whose order can't matter: 7.2 s → 6.0 s.
- **Cold and warm builds produce the same semantic index.** A metadata key whose value is `undefined`, such as `extends` on a tsconfig without one, was indexed when the graph had just been compiled, but not when it came from the cache, which stores it as JSON and so drops the key. The index now reads metadata the way JSON keeps it. Warm builds are unchanged.
- **Searches are about 25% faster end to end and use 20–37% less memory, with the same results.** On a 3,148-file repository, `ontoly search` went from 1.5–1.6 s and 725–850 MB to 1.1–1.2 s and 535–590 MB. Ranking is 1.8 times faster, and 500 searches across five categories returned exactly what the previous ranking did.
  - When other candidates exist, the fuzzy scan stops at the 250 matches it keeps instead of testing every entry.
  - Display names are no longer tokenized again on every query, and each entry's searchable text is built once per query instead of in four scoring functions.
  - `ontoly search` and `ontoly find` check the semantic index against the graph hash in `metadata.json` instead of parsing the whole graph, and fall back to the graph when they don't match.

### Changed

- **Releases publish with npm trusted publishing.** The publish workflow authenticates to npm with the GitHub Actions OIDC token instead of a stored `NPM_TOKEN`, so there is no publish token to rotate or to expire mid-release. Packages are packed with pnpm, which resolves `workspace:` dependencies, and published with npm 11, which supports trusted publishing. `NPM_TOKEN` remains a fallback until every package trusts the workflow, and the redundant `npm access` step, which needs a token, is gone.
- **`index.json` refers to entries by offset.** In the semantic index file, postings, vocabulary node ids and neighbor ids now hold positions in `entryIds` instead of repeating each stable id, which averaged 70 characters. On a 3,148-file repository the file shrinks from 138.6 MB to 70.7 MB and reads in half the time, and `ontoly search` peaks at 0.73 GB instead of 1.21 GB. Ontoly reads both forms, so existing bundles keep working. Tools that read `index.json` directly should map numbers through `entryIds`.
- **The output bundle stores each node and relationship once.** On a 3,148-file repository it shrinks from 447 MB to 336 MB, and the bundle manifest's `version` is now `2.0.0`:
  - `nodes/all.json` and `relationships/all.json` are gone. They repeated `SoftwareGraph.json`, whose `nodes` and `edges` are the same lists; `nodes/by-type/` and `relationships/by-type/` remain.
  - Community files list their members as `nodeIds` and `edgeIds` instead of embedding every node and edge; look the records up in `SoftwareGraph.json`. The largest one went from 47.8 MB to 3.7 MB. Counts, types and representative nodes are unchanged.
  - Splitting the graph into communities filtered the whole graph once per community. It now buckets nodes and relationships in one pass, so graphs with many disconnected parts no longer take quadratic time.
- **The compiler cache checks products by the sha256 of their file.** A warm build verified `products.json` by serializing the parsed products again and hashing the result. The manifest now records the sha256 of the bytes written, and loading hashes the bytes it already read for parsing. On a 3,148-file repository the cache-loading stage went from 1.9 s and 1,051 MB of heap to 0.9 s and 570 MB.
  - The compiler cache version is now 2.0.0, so the first build after upgrading rebuilds the cache once.
  - `persistCompilerSnapshot(graph, options, manifest, products)` now takes `manifest` as a function of the products digest, and the new `loadCompilerProductsWithDigest` reads the products back with it.

### Security

- Updated Next.js from 16.2.12 to 16.3.8 and `@next/mdx` from 16.2.10 to 16.3.8 (site), fixing the critical Next.js advisories GHSA-p293-qw3h-jr36, GHSA-2xp9-vwfh-vxw4 and GHSA-vcvr-r3jv-pc5j.
- Refreshed the site's transitive `sharp` (0.35.5), `nanoid` (3.3.20), `source-map-js` (1.2.2) and `baseline-browser-mapping` (2.11.27) to patched versions within their existing ranges.

## 1.3.4

### Fixed

- **File discovery honours `.gitignore`.** Inside a Git work tree, the compiler lists files the way Git does (`git ls-files --cached --others --exclude-standard`). Gitignored build output and generated code are no longer indexed, and nested repositories, such as submodules or worktrees checked out inside the tree, are skipped. The fixed skip list and `exclude` still apply on top. Outside Git, the directory walk is unchanged.
- **`ontoly.config.*` is loaded.** With no config path given, the compiler now looks for `ontoly.config.ts`, `.mts`, `.mjs` or `.js` in the repository root, so `exclude`, `parsers` and the other fields take effect in `ontoly build`. Before, no config was read unless a path was passed, and a `.ts` config never was. A TypeScript config needs Node.js 22.18 or later.
  - A config found in the root that cannot be loaded warns (`ONTOLY_CONFIG_NOT_LOADED`) and the build uses the defaults.
  - A config given by path that cannot be loaded throws.
- **`ontoly init` writes a config that loads without a local install.** The generated `ontoly.config.ts` imports `OntolyConfig` as a type only, so a globally installed CLI can load it.

## 1.3.3

### Fixed

- **False-positive `TYPESCRIPT_BROKEN_IMPORT` on non-source files** — `resolveImport()` now accepts imports that TypeScript resolves to real files on disk (`.json`, `.css`, `.scss`, `.svg`, `.wasm`, etc.) even when they are not in the analyzed source set. Previously, any import target not in `relativeFiles` was flagged as broken.
- **Diagnostic tripling in capabilities** — `repositoryHealth` and `riskAnalysis` capabilities no longer re-emit all compiler diagnostics as their own findings. Diagnostics are now counted in statistics instead of duplicated.

## 1.3.2

### Fixed

- **Per-file tsconfig resolution for multi-project repos** — import resolution now finds the nearest `tsconfig.build.json` or `tsconfig.json` per source file directory instead of using only the root config. Monorepos with separate tsconfigs per app/lib (e.g. `apps/api/tsconfig.build.json` with different path mappings) no longer produce false-positive `TYPESCRIPT_BROKEN_IMPORT` findings.

## 1.3.1

### Fixed

- **`TYPESCRIPT_BROKEN_IMPORT` false positives on NestJS projects** — `loadProjectCompilerOptions` now checks `tsconfig.build.json` first, then `tsconfig.json`, then `jsconfig.json`. Projects using NestJS conventions with path mappings in `tsconfig.build.json` no longer produce spurious broken-import findings.

## 1.3.0

### Added

- **`GUARDS` relationship type** in `@0xsarwagya/ontoly-core` — represents a guard protecting a route.
- **Guard-to-route edge propagation** in `@0xsarwagya/ontoly-semantic` — `@UseGuards()` decorators now create `GUARDS` edges directly on route nodes, not just on handlers/controllers. Downstream tools can check `incoming(route)` for guard protection without traversing through handlers.

## 1.2.0

Go language support — the third language in Ontoly. Validated across 3 real-world
Go repositories (gin-examples, fzf, gorm): 178 files, 3,789 symbols, 11,009
relationships, 132 semantic facts, zero parse errors.

### Added

- **Go language support** via tree-sitter-go.
  - **`@0xsarwagya/ontoly-go`**: tree-sitter-based Go semantic model analyzer.
    Extracts packages, structs (with embedded types and struct tags), interfaces,
    functions, methods (with value/pointer receivers), imports (aliased, side-effect,
    dot), constants, variables, type aliases, call expressions (including goroutines),
    and Go 1.18+ generics type parameters.
  - **`@0xsarwagya/ontoly-semantic-go`**: Go semantic bridge converting
    `GoProject` into `CompilerSymbol`/`CompilerRelationship` artifacts, plus
    6 Go framework analyzers:
    - **Gin** — route, handler, middleware, route-group detection
    - **Echo** — route, handler, middleware, route-group detection
    - **Fiber** — route, handler, middleware, route-group detection
    - **Chi** — route, middleware, mount/route-group detection
    - **gRPC** — service implementation, interceptor, server detection
    - **GORM** — model (via embedded `gorm.Model` or `gorm:` tags), connection,
      migration detection
  - **`@0xsarwagya/ontoly-parser-go`**: `createGoFrontendPass()` CompilerPass
    wiring `.go` files into the Ontoly compiler pipeline.
- Go pass registered in `defaultCompilerPasses()` — `ontoly build` now
  automatically analyzes `.go` files alongside TypeScript, Python, and OpenAPI.

### Validation Results

| Repository | Files | Structs | Interfaces | Functions | Methods | Calls | Symbols | Relationships | Time |
|---|---|---|---|---|---|---|---|---|---|
| gin-examples | 52 | 14 | 3 | 101 | 28 | 805 | 539 | 1,302 | 64ms |
| fzf | 57 | 78 | 2 | 277 | 501 | 6,190 | 1,948 | 5,407 | 398ms |
| gorm | 69 | 102 | 62 | 108 | 457 | 4,665 | 1,302 | 4,300 | 271ms |
| **Total** | **178** | **194** | **67** | **486** | **986** | **11,660** | **3,789** | **11,009** | **733ms** |

## 1.1.0

Stable release adding Python language support, AI/ML framework analyzers,
full JS/TS framework coverage, and deterministic graph diffing. Validated
at scale across 11 OSS repos (459K nodes, 699K edges).

### Added

- **Python language support** — the first non-JS/TS language in Ontoly.
  - **`@0xsarwagya/ontoly-python`**: tree-sitter-based Python semantic model
    analyzer. Extracts classes (with inheritance), functions (async, params,
    return annotations), methods (static/classmethod/property), imports
    (absolute and relative), decorators, calls, variables, and assignments.
  - **`@0xsarwagya/ontoly-semantic-python`**: Python semantic bridge converting
    `PythonProject` into `CompilerSymbol[]` and `CompilerRelationship[]`.
  - **`@0xsarwagya/ontoly-parser-python`**: CompilerPass wrapper
    (`createPythonFrontendPass()`) that filters `.py` files from source
    inventory and produces `language: "python"` symbols.
  - Python frontend pass registered in `defaultCompilerPasses()` — Python
    files are now analyzed automatically alongside TypeScript.
- **Python framework analyzers** (6 total):
  - **Django**: models (`models.Model`), class-based and function-based views,
    middleware.
  - **FastAPI**: route decorators, Pydantic models (`BaseModel`), dependency
    injection (`Depends()`).
  - **PyTorch**: `nn.Module` models, `Dataset` subclasses, `@torch.no_grad` /
    `@torch.jit.script` decorated functions.
  - **TensorFlow / Keras**: `Model` and `Sequential` subclasses, custom
    `Layer` and `Callback` subclasses, `@tf.function` graph functions.
  - **HuggingFace Transformers**: `PreTrainedModel` subclasses, `Trainer`
    subclasses, `PreTrainedTokenizer` subclasses, `pipeline()` calls.
  - **scikit-learn**: `BaseEstimator`/`ClassifierMixin`/`RegressorMixin`
    subclasses, `TransformerMixin` subclasses, `Pipeline`/`make_pipeline`
    calls.
- **38 Python framework signatures** added to `FRAMEWORK_SIGNATURES` (Django,
  FastAPI, Flask, Starlette, Tornado, aiohttp, Sanic, SQLAlchemy, Alembic,
  Tortoise ORM, Pydantic, Celery, pytest, PyTorch, PyTorch Lightning,
  TensorFlow, Keras, HuggingFace Transformers/Datasets/Diffusers/Accelerate/
  PEFT/TRL, scikit-learn, JAX, Flax, Optax, XGBoost, LightGBM, ONNX,
  ONNX Runtime).
- **Full JS/TS framework coverage** (17 semantic analyzers):
  - Next.js, React, Angular, Vue, Remix, SvelteKit, Astro, Nuxt, tRPC,
    Prisma, Drizzle, Koa, Elysia, NestJS, Express, Hono, Fastify.
  - 31 new `FRAMEWORK_SIGNATURES` for package.json-level detection.
- **`@0xsarwagya/ontoly-diff`**: deterministic graph diffing with
  `diffSoftwareGraphs(base, head)` returning added, removed, and modified
  nodes and edges. `ontoly diff` CLI command. Governed by RFC 0005.
- Python-specific directories (`__pycache__`, `.venv`, `.tox`, `.mypy_cache`,
  `.pytest_cache`, `.eggs`) added to repository discovery ignore list.
- 6 Python OSS repos added to validation system: FastAPI, Flask, Django,
  HuggingFace Transformers, scikit-learn, PyTorch.
- Validation runner auto-clones repos with `gitUrl` when missing locally.

### Removed

- `createPlaceholderAnalyzer` — all formerly-placeholder frameworks now
  have real semantic analyzers.

### Validation results (full scale)

| Repository | Language | Nodes | Edges | Diagnostics |
|---|---|---|---|---|
| Flask | Python | 1,700 | 2,079 | 0 |
| FastAPI | Python | 11,634 | 16,054 | 0 |
| Django | Python | 57,895 | 77,851 | 202 |
| scikit-learn | Python | 26,894 | 38,346 | 0 |
| Transformers | Python | 122,933 | 191,914 | 0 |
| PyTorch | Python | 173,719 | 250,746 | 0 |

241 tests passing across 36 test files.

## 1.1.0-alpha.2

Full framework support across 17 semantic analyzers covering all major
JS/TS frameworks. Upgrades placeholders to real analyzers and expands
package-level detection to 48 framework signatures.

### Added

- **Next.js** analyzer: App Router pages & API routes, Pages Router,
  middleware.ts detection — produces `Route` and `Middleware` graph nodes.
- **React** analyzer: PascalCase function/class component detection,
  custom hook detection as `Provider` nodes.
- **Angular** analyzer: `@Component`, `@NgModule`, `@Injectable`,
  `@Pipe`, `@Directive` decorators, `CanActivate` guard detection.
- **Vue** analyzer: `defineComponent()` components, composable detection.
- **Remix** analyzer: flat file routes (v2), loader/action exports.
- **SvelteKit** analyzer: `+page.ts`, `+page.server.ts`, `+server.ts`
  API endpoints.
- **Astro** analyzer: `src/pages/` file-based routing with API endpoint
  detection.
- **Nuxt** analyzer: `pages/` routes, `server/api/`, `server/routes/`,
  `server/middleware/`.
- **tRPC** analyzer: `router()` / `createTRPCRouter()` controller
  detection.
- **Prisma** analyzer: model detection from PrismaClient usage patterns.
- **Drizzle** analyzer: `pgTable`, `mysqlTable`, `sqliteTable` schema
  detection.
- **Koa** HTTP-call-style route analyzer via `@koa/router`.
- **Elysia** HTTP-call-style route analyzer.
- 31 new `FRAMEWORK_SIGNATURES` entries for package.json-level detection
  (Angular, Vue, Nuxt, Svelte, SvelteKit, Remix, Astro, Solid, Gatsby,
  Koa, Elysia, Sequelize, Knex, Pinia, Vuex, Redux Toolkit, Zustand,
  Jotai, Recoil, MobX).

### Removed

- `createPlaceholderAnalyzer` — all formerly-placeholder frameworks now
  have real semantic analyzers.

## 1.1.0-alpha.1

First alpha of the 1.1 release train. Adds deterministic graph diffing
as a first-class primitive.

### Added

- `@0xsarwagya/ontoly-diff` package with `diffSoftwareGraphs(base, head)`
  returning added, removed, and modified nodes and added or removed
  edges. Governed by RFC 0005.
- `ontoly diff <base-graph.json> <head-graph.json> [--json]` CLI command.
- RFC 0005 (Graph Diffing) in `rfcs/0005-graph-diffing.md`.
- Documentation page `docs/graph-diffing.md`.

### Changed

- `ontoly diff` now performs deterministic graph-structure diffing per
  RFC 0005 instead of the prior validation-lab regression check that
  merged coverage, trust, and performance deltas from sibling files.
  Users who relied on the metric-delta behavior should read those
  values from validation-lab dashboards and regression reports
  directly.

### Removed

- `validation/tools/graph-diff.mjs`, the validation-lab regression
  script that previously backed `ontoly diff`. Deterministic diffing
  now lives in `@0xsarwagya/ontoly-diff`.

### Non-goals

- Rename detection, move detection, and semantic interpretation are
  intentionally out of scope for this alpha. A future RFC will add
  them as an opt-in layer.

## 1.0.0

First stable release of the Ontoly Software Graph engine.

### Changed

- Removed stale alpha and release candidate readiness reports.
- Removed orphaned `validate-agent-workflows.mjs` validation script.
- Removed duplicate root `test:unit` and `benchmark` script aliases.
- Updated Next.js from 16.2.10 to 16.2.12 (site).
- Added pnpm overrides to resolve transitive sharp (<0.35.0) and postcss
  (<8.5.18) vulnerabilities.
- Cleaned up README references to deleted reports and RC-era language.

## 1.0.0-rc.22

### Security

- In-memory compiler inputs now reject absolute, drive-qualified, UNC, NUL,
  empty, and parent-traversal source paths before zero-disk or materialized
  analysis. Canonical path aliases are deduplicated deterministically before
  scratch files are written.

## 1.0.0-rc.21

### Added

- Added first-class JavaScript analysis for `.js`, `.jsx`, `.mjs`, and `.cjs`
  alongside the existing TypeScript source extensions.
- Added deterministic CommonJS `require()`, `module.exports`, `exports.*`, ESM,
  dynamic `import()`, JSX, and `jsconfig.json` support to the semantic frontend.
- JavaScript graph nodes now carry `language: "javascript"` while preserving the
  same stable IDs, graph schema, framework analyzers, and query behavior as
  TypeScript nodes.

## 1.0.0-rc.20

### Added

- Added deterministic incremental compiler snapshots with exact source,
  configuration, compiler-pass, and validation-hook invalidation.
- Added bounded deterministic worker execution through the compiler API and
  the CLI `--workers` option.
- Added compiler progress events and stage profiles covering elapsed time and
  memory deltas.
- Added `--no-cache` and `--progress` CLI controls for local builds.
- Added TypeScript incremental builder reuse for long-lived filesystem
  processes while preserving isolated in-memory builds.
- Compiler: `resolveOntolyConfig(config)` helper exported from
  `@0xsarwagya/ontoly-compiler` for callers that build compiler input by
  hand and want the same normalization `loadOntolyConfig` applies.

### Changed

- The default local build now reuses validated compiler products and graph
  snapshots when all deterministic fingerprints match.
- TypeScript semantic models are emitted once as compiler products and reused
  by bundle generation instead of reparsing the project.
- Output generation reuses a single query engine and avoids duplicate graph
  serialization.
- Compiler: `CompilerContext.config` narrowed from `OntolyConfig` to the new
  `ResolvedOntolyConfig` — array (`include`, `exclude`, `plugins`) and record
  (`parsers`) fields are no longer possibly `undefined` after
  `loadOntolyConfig` / `createCompilerContext`. `ResolvedOntolyConfig extends
  OntolyConfig`, so any consumer typed against `OntolyConfig` remains
  source-compatible; only readers that explicitly branched on
  `config.exclude === undefined` see a difference (the branch is now
  unreachable). User-facing `OntolyConfig` is unchanged — `ontoly.config.ts`
  keeps its optional fields.

### Performance

- A repeated unchanged smoke build completed in 14 ms versus 602 ms cold,
  preserved the graph hash, and skipped eight semantic pipeline stages.

## 1.0.0-rc.5

### Added

- Added in-memory source processing. `buildSoftwareGraphFromMemory` (exported
  from `@0xsarwagya/ontoly-compiler`) builds a Software Graph from a
  `{ path: contents }` map with two strategies:
  - `materialize` (default): writes sources to a private scratch directory,
    runs the standard on-disk pipeline, then removes the directory.
  - `zero-disk`: serves sources from memory end to end via a `SourceProvider`
    and an in-memory `ts.CompilerHost`; no provided source touches disk.
- Added the `SourceProvider` contract, `InMemorySources` type, and
  `createInMemorySourceProvider` to `@0xsarwagya/ontoly-compiler`. The compiler
  discovery, source inventory, repository-intelligence, TypeScript frontend, and
  OpenAPI frontend now read through the provider when one is supplied.
- Added `createInMemoryCompilerHost` to `@0xsarwagya/ontoly-typescript` and an
  optional `host` on the TypeScript frontend/analyzer inputs.
- Exposed `defaultCompilerPasses()` as a public convenience from
  `@0xsarwagya/ontoly-cli` so callers can supply the batteries-included pass set
  to `buildSoftwareGraph` and `buildSoftwareGraphFromMemory`.

## 1.0.0-rc.3

### Fixed

- History indexing now fails closed with a structured
  `HISTORY_INDEXING_FAILED` error instead of silently producing empty history
  artifacts when Git history collection fails.
- Git history collection now uses a 128 MiB output buffer and reports buffer
  failures explicitly.
- Successful History artifacts now include `historyIndexed` and
  `historyStatus` provenance so users and agents can distinguish indexed-empty
  history from unavailable history.
- Added CLI version support through `ontoly --version`, `ontoly -v`, and
  `ontoly version --json`.
- Added command-specific help for `ontoly history`, `ontoly hotspots`,
  `ontoly ownership`, `ontoly cochanges`, and `ontoly stability`.

## 1.0.0-rc.2

### Added

- Added `@0xsarwagya/ontoly-enhancer-history`, an official deterministic
  enhancer that derives repository history, ownership, hotspots, co-change
  relationships, churn, stability, and architectural drift from Git history and
  the immutable Software Graph.
- Added temporal intelligence APIs to `@0xsarwagya/ontoly-intelligence`:
  `history`, `ownership`, `hotspots`, `churn`, `cochanges`, and `stability`.
- Added CLI commands `ontoly history`, `ontoly history build`,
  `ontoly history feature`, `ontoly hotspots`, `ontoly ownership`,
  `ontoly churn`, `ontoly cochanges`, and `ontoly stability`.
- Added MCP capabilities `History`, `Ownership`, `Hotspots`, `Cochanges`, and
  `Stability`.
- Added temporal sections to Evidence Packs when a History artifact is
  available: `history`, `ownership`, and `stability`.
- Added repository-history validation questions under `validation/history`.

### Unchanged

- No Software Graph schema changes.
- No compiler behavior changes.
- No retrieval or ranking changes.
- No framework analyzer changes.
- No LLMs, embeddings, vector search, or AI reasoning.

## 1.0.0-rc.1

### Release Engineering

- Bumped the root workspace, publishable packages, plugins, Agent Skills, site
  metadata, and compatibility matrices to `1.0.0-rc.1`.
- Added RC-safe npm publish guards, release-version validation, npm pack
  artifact validation, and clean first-user smoke validation.
- Expanded GitHub Actions coverage for PR CI, release verification, package
  validation, docs validation, security checks, CodeQL, and Dependabot.
- Refreshed public package READMEs so every package documents purpose,
  installation, API entrypoint, example usage, and release status.
- Added `NEW_USER_REPORT.md`, `RC_READINESS.md`, `GOVERNANCE.md`, and
  `THIRD_PARTY_NOTICES.md` release-readiness evidence.

### Unchanged

- No Software Graph schema changes.
- No compiler behavior changes.
- No CALLS generation changes.
- No retrieval, ranking, semantic generation, framework analyzer, MCP, or
  capability behavior changes.

## 0.1.0-alpha.19

### Added

- Added `@0xsarwagya/ontoly-enhancer-semantics`, an official deterministic
  enhancer that derives feature ownership, domain vocabulary, intent
  vocabulary, semantic neighborhoods, confidence, and a Graphify-style concept
  graph from the immutable Software Graph and Semantic Index.
- Added `@0xsarwagya/ontoly-intelligence`, a deterministic API over
  `SoftwareGraph`, `SemanticIndex`, and `Semantics` for query expansion,
  feature ownership, bounded evidence, and semantic neighborhoods.
- Added `ontoly semantics build`, `ontoly semantics inspect`, and
  `ontoly semantics validate`.
- Added MCP capabilities `SemanticNeighborhood`, `FeatureOwnership`,
  `IntentExpansion`, and `SemanticContext`.

### Unchanged

- No Software Graph schema changes.
- No compiler behavior changes.
- No CALLS generation changes.
- No LLMs, embeddings, vector search, or AI reasoning.

## 0.1.0-alpha.18

### Improved

- Completed deterministic NestJS method-level semantic resolution for
  `this.*`, `super.*`, local method, and injected-service method calls using
  TypeScript symbol resolution.
- Added NestJS runtime topology facts for BullMQ processors, cron handlers,
  event handlers, websocket gateways, repository injection, queue injection, and
  model injection without changing the Software Graph schema.
- Added deterministic NestJS runtime-topology corpus metadata and unit coverage
  for processor-to-service-to-repository traversal.

### Validation

- Verified `pnpm check-types`, `pnpm test`, `pnpm build`, documentation checks,
  package validation, semantic evaluation, validation lab, and private-repository retrieval
  benchmark.
- Fresh private-repository graph build produced 21,686 nodes, 52,548 edges, and 5,823 `CALLS`
  edges.
- Preserved and improved the private-repository retrieval target: 40 PASS, 0 PARTIAL, 0 FAIL,
  39 Top-1, 40 Top-K, and 0 errors.

## 0.1.0-alpha.17

### Maintained

- Completed a behavior-preserving engineering-excellence sweep before the next
  release candidate.
- Removed unused private CLI plumbing without changing compiler, graph,
  retrieval, MCP, capability, or Skills behavior.
- Added `reports/alpha17-engineering-excellence.md` with measured runtime LOC,
  public exports, package dependency graph, largest functions, and validation
  evidence.

### Validation

- Verified `pnpm check-types`, `pnpm test`, `pnpm build`, documentation checks,
  package validation, skills validation, semantic evaluation, validation lab,
  and performance benchmark.
- Preserved the alpha.16 private-repository retrieval target: 40 PASS, 0 PARTIAL, 0 FAIL,
  38 Top-1, 40 Top-K, and 0 errors.

## 0.1.0-alpha.16

### Stabilized

- Restored alpha.14 retrieval quality after the alpha.15 enhancer release by
  fixing action-oriented Semantic Index ranking for queries such as
  `What code calculates sleep duration averages for thresholds?`.
- Added a bounded executable-action ranking signal so method/function candidates
  can outrank owner classes when the user is explicitly asking for code that
  performs an action.
- Preserved the alpha.15 enhancer fixes while improving the private-repository 40-question
  Ontoly benchmark to 40 PASS, 0 PARTIAL, 0 FAIL, and 38 Top-1 results.

### Validation

- Added regression tests for `calculateSleepDurationAverages` ranking,
  file-location utility lookup, and capped-bucket identifier seeding.
- Verified `pnpm check-types`, `pnpm test`, and `pnpm build`.

## 0.1.0-alpha.15

### Release Candidate

- Bumped the root workspace and all publishable Ontoly packages/plugins to
  `0.1.0-alpha.15`.
- Froze the public API surface for Release Candidate validation; the CLI package remains an
  intentional public aggregate API.
- Updated public documentation, site metadata, skills, compatibility matrices,
  and package READMEs from alpha language to Release Candidate language.
- Moved public site metadata to `https://oss.sarwagya.wtf/ontoly` and declared the
  legacy `https://oss.sarwagya.wtf/ontoly` redirect target.
- Normalized CLI help formatting and added coverage for tab-free help output.
- Added release engineering evidence for CODEOWNERS, package metadata, npm pack
  dry-runs, public GitHub clean-room smoke tests, and Release Candidate notes.

### Validation

- Package validation: 16/16 packages pass.
- Skills validation: 14/14 skills pass, including installed-artifact validation.
- Semantic evaluation remains PASS with Ontoly Semantic Understanding Score 100.
- Agent workflow validation remains PASS with 15/15 corpus queries, 2/2 stress
  profiles, and 3/3 skill clients.
- The GitHub publish workflow reruns typecheck, tests, build, and package
  validation before publishing npm packages.

## 0.1.0-alpha.14

### Stabilized

- Improved Semantic Index seed ranking so natural-language queries such as
  `sleep duration thresholds` resolve to repository-local feature owners instead
  of adjacent observation helpers or external package symbols.
- Bounded Semantic Index alias, keyword, inverted-index, and vocabulary payloads
  to prevent huge evidence artifacts and oversized index serialization.
- Added Semantic Index cache validation and repair so stale indexes are rebuilt
  and persisted when graph or index versions change.
- Reused the loaded Semantic Index in CLI capability execution, removing the
  accidental full-index rebuild on every `impact`, `evidence`, and
  `implementation-plan` command.
- Preserved Evidence Pack ranking through serialization and scoped graph
  diagnostics to selected evidence files/nodes.

### Validation

- Expanded the deterministic agent workflow regression corpus around sleep
  duration thresholds, batch-data observations, authentication, JWT, signals,
  and FHIR/PlanDefinition queries.
- Refreshed validation dashboards, semantic reports, performance reports,
  badges, and website assets after release-gate validation.

## 0.1.0-alpha.13

### Stabilized

- Added enforced execution budgets, partial results, and profiling metadata for
  long-running semantic capabilities, including `ImplementationPlan`,
  `ImpactAnalysis`, and `EvidencePack`.
- Bounded Evidence Pack generation so agent workflows never serialize the full
  graph and always return compact ranked evidence.
- Hardened Semantic Index hashing and fuzzy retrieval for large repositories.
- Fixed validation-lab determinism checks to distinguish compiler
  nondeterminism from actively changing repository input.
- Restored package configuration ownership edges for workspace config files.

### Validation

- Added the deterministic agent workflow regression corpus for
  Search -> Locate -> Impact -> Evidence Pack -> Implementation Plan.
- Refreshed the alpha validation baseline with per-stage performance metrics.

## 0.1.0-alpha.9

### Changed

- Made LLM Enhancement mandatory for every LLM-facing Ontoly workflow.
- Updated Agent Skill validation to verify installed skill references include
  mandatory LLM Enhancement guidance.
- Added public LLM Enhancement documentation and linked it from README, MCP,
  Capabilities, Agent Skills, FAQ, and Skills docs.

## 0.1.0-alpha.6

### Added

- Added `@0xsarwagya/ontoly-capabilities`, the deterministic Semantic Capability Engine over the Software Graph.
- Added high-level CLI commands for `explain`, `impact`, `implementation-plan`, `ownership`, `health`, `repository-summary`, `risk`, and `request-trace`.
- Exposed semantic capability results through MCP while preserving existing primitive MCP capabilities.
- Added first-class public docs pages for every official Agent Skill.
- Added a deterministic 250-question semantic capability corpus under `validation/questions`.

### Changed

- `ImpactAnalysis` now uses the shared capability result schema across CLI, MCP, and package APIs.
- Documentation now links Skills through `oss.sarwagya.wtf/ontoly/docs/skills` instead of only GitHub source paths.

## 0.1.0-alpha.5

### Added

- Interactive folder selection for bare `ontoly build` and `ontoly output` in TTY sessions.
- Human phrase normalization for Query Engine lookup.
- Grouped affected nodes and external boundaries in CLI `impact` and MCP `ImpactAnalysis`.
- Deterministic external package boundary `CALLS` edges for imported package method calls.

### Changed

- Updated the Impact Analysis skill to avoid spelling-variant command fan-out.
- Bumped changed runtime packages for npm publication.

## 0.1.0-alpha.1

Initial public alpha public preview.

### Added

- Deterministic Software Graph schema and RFC process.
- TypeScript frontend for modules, functions, classes, interfaces, imports, and exports.
- Compiler pipeline, graph validation hooks, diagnostics, and serialization.
- Query Engine, MCP runtime, CLI, and graph artifact generation.
- Semantic Model, framework analysis surface, validation lab, semantic evaluation harness, and performance lab.
- Official Agent Skills collection with installed-artifact validation.

### Hardened

- MCP capability input validation with structured errors.
- Skill installation so each skill is self-contained when installed independently.
- Package metadata and CI release gates for npm and GitHub readiness.

### Known Limitations

- Ontoly Alpha focuses on TypeScript repositories.
- Framework analyzers are intentionally conservative.
- Binary graph serialization is not part of this release.

See [Known Limitations](docs/known-limitations.md) and [Roadmap](ROADMAP.md).
