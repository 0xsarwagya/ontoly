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

Use one of the stable ids printed in the suggestion. Ambiguity is expected when
multiple classes, methods, or functions share a name across files. When more than
ten match, only the ten most likely are listed: use a qualified name such as
`Class.method`, or `ontoly inspect <file>` to list the ids in one file.

## `ONTOLY2002 No Software Graph found`

Read commands do not build a graph themselves. `ONTOLY2003` means that there is
one but it cannot be read.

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

Memory grows with the amount of source. A TypeScript monorepo with 13,652 files
and 49 MB of source builds with a Node.js heap of 3.2 GB; a small repository
needs a few hundred MB.

`ontoly build` can use up to three quarters of the memory the machine or
container has, so you don't have to set anything.

`ONTOLY4003` means that was not enough. Build on a machine with more memory, or
skip directories you don't need in `ontoly.config.ts`:

```ts
export default {
  exclude: ["generated", "apps/legacy"],
};
```

Node.js sometimes aborts a build before Ontoly can stop it. That also gives
`ONTOLY4003`, with Node's own output above it. The cause is usually a lack of
memory; the `FATAL ERROR` line in that output says so when it is.

To set the limit yourself, in MB, use Node's own option. Ontoly then leaves it
as it is:

```sh
NODE_OPTIONS=--max-old-space-size=8192 ontoly build .
```

In PowerShell:

```powershell
$env:NODE_OPTIONS = "--max-old-space-size=8192"; ontoly build .
```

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
