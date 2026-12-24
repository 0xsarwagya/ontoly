# CLI

The CLI builds, inspects, validates, and benchmarks the Software Graph.

Start with help:

```sh
ontoly --help
ontoly build --help
ontoly output --help
ontoly inspect --help
ontoly trace --help
ontoly evaluate --help
```

Common workflow:

```sh
ontoly build .
ontoly inspect src/service.ts
ontoly trace fn:src/index.ts:main
ontoly coverage
ontoly explain AuthService
ontoly impact UserRepository --mode local --json
ontoly evidence "remove PlanDefinition support"
ontoly implementation-plan "remove PlanDefinition support" --budget 80
ontoly doctor
ontoly evaluate
ontoly leaderboard
ontoly skills validate
ontoly enhancer list
ontoly enhancer run semantic-index .
```

## Commands

- `ontoly build [root]`
- `ontoly output [root]`
- `ontoly analyze [root]`
- `ontoly semantic [root]`
- `ontoly frameworks [root]`
- `ontoly inspect [file-or-node]`
- `ontoly trace <node-id-or-name>`
- `ontoly stats [root]`
- `ontoly architecture [root]`
- `ontoly explain [query]`
- `ontoly impact <node-id-or-query>`
- `ontoly evidence <query>`
- `ontoly implementation-plan <task>`
- `ontoly ownership <query>`
- `ontoly health [root]`
- `ontoly repository-summary [root]`
- `ontoly risk [query]`
- `ontoly request-trace <route>`
- `ontoly coverage [root]`
- `ontoly report [summary|api|dependencies|configuration|framework|frameworks|controllers|routes|modules|providers|workspace]`
- `ontoly search <concept>`
- `ontoly find <concept>`
- `ontoly locate <feature>`
- `ontoly graph [root]`
- `ontoly query <operation> [target]`
- `ontoly doctor [root]`
- `ontoly mcp`
- `ontoly skills <list|validate|doctor>`
- `ontoly enhancer <list|inspect|run|graph|doctor|validate>`
- `ontoly validate [all|repository|framework]`
- `ontoly evaluate [repository]`
- `ontoly leaderboard`
- `ontoly diff <base.graph> <head.graph>` — deterministic graph diff per [RFC 0005](../rfcs/0005-graph-diffing.md). See [Graph Diffing](graph-diffing.md).
- `ontoly benchmark semantic`
- `ontoly benchmark performance`

Most commands support `--json`.

## JSON Output

Every object a command prints with `--json` or `--format json`, and every
`ontoly mcp` response, carries two fields:

- `ontolyVersion`: the version of the CLI that printed it.
- `schemaVersion`: the version of the JSON output contract, now `1.0.0`.

Additive changes, such as a new field or a new command, keep the major version
of `schemaVersion`. A breaking change, such as a field renamed, moved, removed
or given another type, bumps it. Check the major version before reading the
rest of the output.

These outputs are top-level arrays and stay unversioned, because wrapping them
would break their consumers:

- `ontoly skills validate --global --json`
- `ontoly mcp --list`

`--log-json` lines are log events, not command output, and carry neither field.
The validation-lab scripts behind `validate`, `evaluate`, `leaderboard`,
`benchmark semantic` and `benchmark performance` print their own output.

### Unresolved calls

`query callers`, `query dependents`, `query related`, `query impact` and
`inspect` add `unresolvedCalls` when the target is a function or method.
`impact` puts it in `statistics`, adds a `CAPABILITY_UNRESOLVED_CALLS`
diagnostic and lowers its confidence.

- `name`: the called name that was matched.
- `total` and `inTests`: how many calls with that name have no edge, and how many
  of them are in test files.
- `sites`: the first 20 as `{ file, line, callee, isTest }`, source files first.
- `warning`: set when `total` is above 0, or when no caller was found at all.

When the target of `query callers` is anything else and has no callers, the
result has a `warning` instead. The other commands do not add it.

The text output prints the same warning and sites below the result.

## Interactive Folder Selection

When `ontoly build` or `ontoly output` runs in an interactive terminal without a
root path, Ontoly asks which folder to index:

```sh
ontoly build
# Folder to index [.]:
```

Press Enter to index the current directory. Pass the folder explicitly to skip
the prompt:

```sh
ontoly build .
ontoly build apps/api
ontoly output packages/core
```

Prompt input supports relative paths, absolute paths, and `~/` paths.

Automation never needs to answer prompts. Non-interactive shells, `--json`,
`--log-json`, `--remote`, `--root`, `--no-prompt`, and `--yes` all keep the
command deterministic and use the explicit root or current directory.

## Output Bundle

`ontoly build .` creates a deterministic `ontoly-output/` folder for inspection,
agent consumption, website assets, and release artifacts by default:

```sh
ontoly build .
ontoly output .
ontoly output . --output ontoly-output
ontoly output . --json
```

The bundle includes canonical graph JSON, diagnostics, statistics, semantic
coverage, quality, semantic model, report JSONs, graph community files, and
offline HTML explorers. Every node and relationship appears once in
`SoftwareGraph.json`; reports and community files list the ids of theirs (such
as `nodeIds` and `edgeIds`), so look the records up there. When the compiler
cache holds the same graph or semantic model, the bundle file is a hard link to
it rather than a second copy:

```text
ontoly-output/
  SoftwareGraph.json
  manifest.json
  sources.json
  reports/
  communities/
  html/graph.html
  html/architecture.html
```

Read commands need this graph. Without one they fail with `ONTOLY2002` rather
than building it; only `ontoly mcp` builds one in memory at start.

`sources.json` records the sha256, size and mtime of every source file and the
Git HEAD the graph was built from. Read commands compare it with the work tree
and warn on stderr when files changed, were added or were removed since the
build; with `--json` they add a `graphFreshness` object. `ontoly mcp` adds it to
every response and checks the work tree again for each request.

Use `ontoly build . --output .ontoly` when you only want the compact cache-style
graph artifacts. Use `ontoly build . --output .ontoly --bundle` when you want
both `.ontoly/` and `ontoly-output/`. Use `--no-html` to skip HTML files and
`--no-semantic` to skip `semantic-model.json`.

## Incremental Builds

Local `build` and `output` commands keep an internal compiler snapshot in
`.ontoly/cache/compiler`. Ontoly fingerprints source contents, configuration,
pipeline version, compiler pass versions, and validation hooks. An unchanged
build reuses the validated graph and frontend products without parsing the
repository again.

```sh
ontoly build . --progress
ontoly build . --workers 8
ontoly build . --no-cache
```

`--workers` bounds independent work such as source hashing; it does not split a
single TypeScript program across files. JSON output includes cache status,
invalidation details, and per-stage timing. Changing a source reports exact
added, modified, and removed paths before the graph is rebuilt. Long-lived
watch and runner processes also reuse TypeScript's incremental builder.

`build` can use up to three quarters of the machine's memory, more than Node.js
allows by default, so large repositories need no extra settings. See
[A build runs out of memory](./troubleshooting.md#a-build-runs-out-of-memory).

## Remote Repositories

`ontoly build` and `ontoly output` can compile a git repository without a local
checkout:

```sh
ontoly build --remote https://github.com/0xsarwagya/ontoly.git
ontoly output --remote https://github.com/0xsarwagya/ontoly.git
```

Ontoly clones the repository into a temporary directory, builds the graph from
that checkout, and removes the temporary checkout after the command completes.
Relative output paths are resolved against the directory where you ran Ontoly,
not against the temporary clone. The output manifest records the remote URL, and
remote graph metadata uses the git URL as the repository root so hashes do not
change because of temporary clone paths.

```sh
ontoly build --remote https://github.com/0xsarwagya/ontoly.git --output ontoly-output
ontoly build --remote git@github.com:0xsarwagya/ontoly.git --output .ontoly
```

## Logging

Human logs are pretty by default. Automation can request structured logs:

```sh
ontoly build . --log-json
ontoly build . --debug
ontoly build . --trace
```

Supported log levels:

- `info`
- `success`
- `warning`
- `error`
- `debug`
- `trace`

Use `--no-color` to disable ANSI colors.

## Errors

CLI errors include:

- stable error code
- friendly message
- suggested fix
- documentation path
- root cause when available

Example:

```text
ONTOLY1003

Ambiguous node "AuthService": it matches 2 nodes.

Suggestion:
Use one of these stable ids: class:src/auth.service.ts:AuthService, class:src/legacy/auth.service.ts:AuthService
To narrow it, use a qualified name such as Class.method, or run ontoly inspect <file> to list the ids in a file.
```

`ontoly analyze` writes the JavaScript/TypeScript Semantic Model to
`.ontoly/semantic-model.json`.

`ontoly semantic` reads `.ontoly/semantic-model.json` when present and prints a
summary by default. Use `--format json` or `--json` to print the canonical JSON
representation, plus `ontolyVersion` and `schemaVersion`.

`ontoly frameworks` runs the default framework registry against the semantic
model and reports detected frameworks, analyzer versions, analyzer coverage, and
graph coverage.

`ontoly graph` supports:

- `--format summary`
- `--format json`
- `--format mermaid`
- `--format dot`
- `--format graphml`
- `--format html`

HTML output opens the Software Graph Explorer: an offline graph debugger with
Architecture, Dependency, Call Graph, and Full Graph modes.

## Evidence Packs

Use `ontoly evidence` when an agent, MCP client, or human reviewer needs the
smallest graph-backed payload for a question:

```sh
ontoly evidence "remove PlanDefinition support"
ontoly evidence AuthService --limit 8 --json
```

The command returns the shared capability result schema. Its
`statistics.evidencePack` field contains the reusable pack:

- `answer`
- `graphFacts`
- `topNodes`
- `topEdges`
- `relevantFiles`
- `relationships`
- `diagnostics`
- `confidence`
- `suggestedCommands`
- `stableIds`
- `filesToInspect`
- `fallbacks`
- `history`
- `ownership`
- `stability`

Evidence Packs are also available through MCP as `EvidencePack` and through the
enhancer pipeline as `evidence-pack`. There is no separate Ontoly router
package.

## Enhancers

Enhancers are deterministic transformations over graph artifacts. They do not
parse repositories or mutate the Software Graph.

```sh
ontoly enhancer list
ontoly enhancer inspect semantic-index
ontoly enhancer run semantic-index .
ontoly semantics build .
ontoly semantics inspect "sleep duration thresholds" --json
ontoly history build .
ontoly ownership AuthService
ontoly hotspots --limit 10
ontoly cochanges AuthService --json
ontoly enhancer run MarkdownDocs .
ontoly enhancer graph --format mermaid
ontoly enhancer validate --ci
```

`ontoly enhancer run` writes versioned artifacts and cache metadata under
`.ontoly/enhancers/`.

See [Enhancers](enhancers.md) for the API, lifecycle, artifact model, caching,
manifests, and pipeline visualization.

See [Semantic Intelligence](semantic-intelligence.md) for the derived Semantics
artifact and concept graph.

See [Repository Intelligence](repository-intelligence.md) for the derived
History, Ownership, Hotspots, Cochanges, and Drift artifacts.

## Semantic Index Search

Use Semantic Index commands when you know the concept but not the exact graph
symbol:

```sh
ontoly search "sleep thresholds"
ontoly search authentication
ontoly find JWT
ontoly locate notifications
ontoly search "JWT secret" --category configuration --json
```

Supported categories:

- `concept`
- `symbol`
- `feature`
- `configuration`
- `environment`
- `route`
- `entrypoint`
- `repository`

`search`, `find`, and `locate` return matched concepts, ranked candidate
symbols, confidence, evidence, and a recommended capability.

When the query is one identifier or a dotted name such as `AuthService.login`,
entries with exactly that name come first: case-sensitive matches, then
case-insensitive ones. A method's bare name counts, as in `ontoly query`.

`ontoly query` supports:

- `find`
- `callers`
- `callees`
- `dependencies`
- `dependents`
- `related`
- `impact`
- `routes`
- `frameworks`
- `configuration`
- `cycles`

For exact graph traversal, use `ontoly query`. For natural concepts, prefer
`ontoly search` first:

```sh
ontoly search "Plan Definition Resource" --json
ontoly query find "Plan Definition Resource" --json
ontoly query impact "Plan Definition Resource" --json
```

`impact` returns dependent traversal plus grouped affected routes, controllers,
services, modules, configuration, resources, permissions, and external boundary
nodes when present in the graph.

`ontoly architecture` supports:

- `--json`
- `--format mermaid`
- `--format html`
- `--max-nodes`
- `--max-edges`

HTML architecture output opens the same Software Graph Explorer with
Architecture mode selected first.

## Semantic Capability Commands

High-level software-engineering commands are backed by the
`@0xsarwagya/ontoly-capabilities` package. They return the shared capability
schema with summary, evidence, affected nodes, diagnostics, confidence, and
graph provenance.

```sh
ontoly explain AuthService
ontoly impact UserRepository --mode local --json
ontoly evidence "remove PlanDefinition support"
ontoly implementation-plan "remove PlanDefinition support" --budget 80
ontoly ownership auth
ontoly health
ontoly repository-summary
ontoly risk AuthModule
ontoly request-trace "POST /login"
```

Use `--root path` when the first positional argument is a target instead of a
repository path:

```sh
ontoly impact AuthService --root apps/api --json
```

`ontoly coverage` supports:

- `--json`
- `--format human`
- `--format markdown`
- `--format json`

It writes `.ontoly/coverage.json` and `.ontoly/quality.json`.

`ontoly report` supports:

- `--format markdown`
- `--format json`
- `--format mermaid`

Framework reports include:

- `framework`
- `controllers`
- `routes`
- `modules`
- `providers`

## Semantic Evaluation

`ontoly evaluate` runs the deterministic Semantic Evaluation Harness against
the persisted validation corpus. It writes per-repository reports, aggregate
leaderboards, performance data, and semantic regression results under
`validation/semantic/`.

```sh
ontoly evaluate
ontoly evaluate --ci
ontoly leaderboard
ontoly benchmark semantic
```

Use `--ci` to fail the command when the current semantic results regress against
`validation/semantic/regression-baseline.json`.

## Validation Lab

`ontoly validate` runs the permanent validation lab. It uses
`validation/repositories.json`, writes corpus results under `validation/corpus/`,
and generates dashboards, badges, performance reports, and release-gate results.

```sh
ontoly validate all
ontoly validate express
ontoly validate nextjs
ontoly validate react
ontoly benchmark performance
ontoly diff base.graph head.graph
```

Use `--ci` to fail on release-gate regressions. Use `--clone` to materialize all
remote catalog entries during `validate all`; explicit remote targets clone when
missing.

## Agent Skills

`ontoly skills` manages the official portable Agent Skills collection.

```sh
ontoly skills list
ontoly skills validate
ontoly skills doctor
```

`ontoly skills validate` checks `SKILL.md` metadata, shared references,
templates, examples, capability requirements, and agent-evaluation expectations.
Use `--global` to validate the skills installed in your home directory, and
`--output <dir>` to write the reports to a directory.

## Doctor

`ontoly doctor` checks repository readiness and prints recommendations.

```sh
ontoly doctor .
ontoly doctor . --json
```

Recommendations include next commands such as `ontoly build .` and
`ontoly coverage .`.

Doctor also counts the source files in each language and grades how much of the
repository Ontoly can analyze. A missing `package.json` fails only when there are
JavaScript or TypeScript sources and no `package.json`, `tsconfig.json` or
`jsconfig.json` in the repository. The exit code is 1 when any check fails,
except checks with `"severity": "warning"`; the support grade does not change it.

```json
{
  "checks": [{ "name": "package.json", "ok": true, "message": "No package.json found; none of the sources needs one." }],
  "recommendations": ["Run ontoly build . to generate ontoly-output/SoftwareGraph.json."],
  "languages": [
    { "language": "python", "files": 49, "isSupported": true, "manifest": "pyproject.toml" },
    { "language": "kotlin", "files": 3, "isSupported": false, "manifest": null }
  ],
  "support": "partial"
}
```

- `languages` lists each language that has files, most files first.
  - Supported: `typescript`, `javascript`, `python` and `go`.
  - Counted but not analyzed: `java`, `kotlin`, `scala`, `csharp`, `c`, `cpp`,
    `rust`, `ruby`, `php`, `swift` and `dart`.
  - Config, markup and data files are not counted.
- `manifest` is the shallowest manifest in the repository, or `null`:
  - JavaScript and TypeScript: `package.json`, `tsconfig.json` or `jsconfig.json`.
  - Python: `pyproject.toml`, `setup.py`, `setup.cfg` or `requirements*.txt`.
  - Go: `go.mod`.
  - Unsupported languages: always `null`.
- `support` is `supported` when every counted file is in a supported language,
  `partial` when only some are, and `none` when none are.

Two warning checks compare your installation with the running CLI. They never
change the exit code.

- `ontoly installs` lists every `ontoly` on `PATH` with its version, read from
  the installed package (a shim is asked with `--version`). It fails when any
  version differs from the running CLI, and the recommendation gives the
  command that aligns each install, such as
  `~/.nvm/versions/node/v24.16.0/bin/npm i -g @0xsarwagya/ontoly-cli@1.3.6`.
- `ontoly skills` appears when a user-level skills directory exists
  (`~/.claude/skills`, `~/.agents/skills` or `~/.codex/skills`). It runs the
  same validation as `ontoly skills validate --global` and fails when a skill
  needs a newer CLI (`ontoly.min.version`) or has any other issue.

```json
{ "name": "ontoly installs", "ok": false, "message": "~/.nvm/versions/node/v24.16.0/bin/ontoly 1.3.5, /opt/homebrew/bin/ontoly 1.3.6; this CLI is 1.3.6.", "severity": "warning" }
```
