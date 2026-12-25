# Error System

Ontoly CLI errors are structured around stable codes.

```text
ONTOLY1003

Ambiguous node "AuthService": it matches 2 nodes.

Suggestion:
Use one of these stable ids: class:src/auth.service.ts:AuthService, class:src/legacy/auth.service.ts:AuthService
To narrow it, use a qualified name such as Class.method, or run ontoly inspect <file> to list the ids in a file.

Documentation:
docs/getting-started/query-the-graph
```

## Code Ranges

- `ONTOLY0000` unknown internal CLI failure
- `ONTOLY0001` unknown command
- `ONTOLY0002` missing command help
- `ONTOLY1000` user input and command arguments
- `ONTOLY2000` repository and validation infrastructure
- `ONTOLY2002` no Software Graph to read; run `ontoly build`
- `ONTOLY2003` the Software Graph cannot be read; run `ontoly build`
- `ONTOLY4001` graph compilation failed
- `ONTOLY4003` the build ran out of memory, or Node.js aborted it, usually for lack of memory

## JSON Errors

With `--json`, a failed command also prints the error as an object on stdout:

```json
{
  "error": {
    "code": "ONTOLY2002",
    "message": "No Software Graph found in /repo.",
    "suggestion": "Run ontoly build . first, then run this command again.",
    "docs": "docs/troubleshooting.md"
  },
  "ontolyVersion": "1.4.1",
  "schemaVersion": "1.0.0"
}
```

`ONTOLY1003` adds `candidateCount`, the number of matching nodes, and
`candidates`, at most ten of them with the most likely first.

## JSON Logs

Use:

```sh
ontoly build . --log-json
```

Human output remains readable by default. JSON logs are line-delimited records
for automation.
