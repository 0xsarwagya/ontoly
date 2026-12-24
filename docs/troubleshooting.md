---
title: "Troubleshooting"
description: "Fix common Ontoly CLI, graph build, MCP, validation, and Agent Skill issues with evidence-backed steps."
---

## `ONTOLY0001 Unknown command`

Run:

```sh
ontoly --help
```

Then run command-specific help:

```sh
ontoly build --help
```

## `ONTOLY1001 trace requires a node id or node name`

Find a node first:

```sh
ontoly inspect AuthService
ontoly query find AuthService
```

Then trace the exact id or unique name.

## `ONTOLY1003 Ambiguous node`

Use the stable id printed in the suggestion. Ambiguity is expected when multiple
classes, methods, or functions share a name across files.

## No graph artifacts found

Run:

```sh
ontoly build .
```

Then inspect:

```sh
ontoly doctor .
ontoly coverage .
```

## A build runs out of memory

Memory grows with the amount of TypeScript, JavaScript, Python, and Go source.
These estimates come from a 13,652-file TypeScript monorepo:

| Source | Node.js heap |
| --- | --- |
| up to 40 MB | Node's default on a machine with 16 GB or more |
| 50 MB | about 3.2 GB |
| 100 MB | about 6.2 GB |

`ontoly build` measures the source first. If Node's default heap could be too
small, it runs the build again with a larger one, using at most three quarters
of the memory the machine or container has. You don't need to set anything.

`ONTOLY4002` means the repository needs more than that. Build on a machine with
more memory, or skip directories you don't need in `ontoly.config.ts`:

```ts
export default {
  exclude: ["generated", "apps/legacy"],
};
```

`ONTOLY4003` means the larger heap was still too small. Run the command from the
error, which sets the heap size yourself:

```sh
NODE_OPTIONS=--max-old-space-size=8192 ontoly build .
```

A heap size you set in `NODE_OPTIONS` is always used as it is.

## Validation fails locally

Run:

```sh
ontoly evaluate --ci
ontoly validate all --ci
```

Open:

```text
validation/semantic/reports/summary.md
validation/release-gates/report.md
```

These reports distinguish regressions from missing local repositories.
