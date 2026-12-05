# FAQ

## Why does Ontoly exist?

Developer tools keep rebuilding the same understanding of a codebase. Ontoly
builds one deterministic Software Graph so tools can query shared structure.

## Does Ontoly use AI?

No. The graph compiler is deterministic and AI-free. AI tools may consume the
graph through MCP or plugins, but every LLM-facing Ontoly workflow must use
[LLM Enhancement](llm-enhancement.md).

## What languages are supported?

JavaScript, TypeScript, Python, and Go are supported by first-class frontends.
JavaScript and TypeScript, including ESM, CommonJS, JSX, and TSX, go through the
TypeScript Compiler API; Python and Go go through tree-sitter. OpenAPI ships as
an experimental frontend. Other languages remain planned through RFCs and
plugins. See [Known Limitations](known-limitations.md).

## Where are artifacts written?

`ontoly build` writes to `.ontoly/` by default.

## Is the graph deterministic?

Identical input should produce stable node IDs and the same deterministic graph
hash. The validation lab includes determinism gates.

## How do I inspect the graph?

```sh
ontoly inspect AuthService
ontoly query find AuthService
ontoly graph --format mermaid
ontoly graph --format html > graph.html
ontoly architecture --format html > architecture.html
```

## How do I run validation?

```sh
ontoly evaluate
ontoly leaderboard
ontoly validate all
ontoly benchmark performance
```
