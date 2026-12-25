import { readRouteDeclarationSummary } from "@0xsarwagya/ontoly-core";
import { expect, it } from "vitest";
import { generateArtifacts } from "./project";
import { ROUTER_FIXTURES } from "./router-fixtures";

/** `GET:/users -> list`, with what is only known at run time before and after the path. */
function describeRoutes(source: string): readonly string[] {
  const { symbols, relationships } = generateArtifacts({ "main.go": source });
  const routes = symbols.filter((symbol) => symbol.kind === "Route").map(({ id, name, metadata }) => {
    const handlers = relationships
      .filter((relationship) => relationship.type === "HANDLES" && relationship.from === id)
      .map((relationship) => relationship.to.split(":").at(-1));
    const { unresolvedPrefix, unresolvedSuffix } = metadata ?? {};
    return [
      `${name} -> ${handlers.join(", ") || "none"}`,
      ...(unresolvedPrefix === undefined ? [] : [`after ${unresolvedPrefix}`]),
      ...(unresolvedSuffix === undefined ? [] : [`before ${unresolvedSuffix}`]),
    ].join(" ");
  });
  const missed = symbols.flatMap((symbol) => readRouteDeclarationSummary(symbol.metadata)?.missing ?? []);
  return [...routes, ...missed.map(({ line }) => `missed on line ${line}`)];
}

it("lists the same routes for every router and wrapper fixture", () => {
  const routes = Object.fromEntries(ROUTER_FIXTURES.map(([title, source]) => [title, describeRoutes(source)]));

  expect(routes).toMatchInlineSnapshot(`
    {
      "chi: group": [
        "GET:/api/users -> list",
        "GET:/users -> show",
      ],
      "chi: helper, called twice": [
        "GET:/api/orders -> show",
        "GET:/api/users -> list",
      ],
      "chi: helper, never called": [
        "missed on line 11",
      ],
      "chi: run-time end beside a parameter": [
        "GET:/users/ -> show before {os.Getenv()}",
        "GET:/users/{id} -> list",
      ],
      "chi: run-time end beside the same start": [
        "GET:/users/ -> list",
        "GET:{/users/{os.Getenv()}} -> show before {os.Getenv()}",
      ],
      "chi: run-time group": [
        "GET:/users -> list after {group}",
      ],
      "chi: run-time group, empty path": [
        "GET:/ -> list after {group}",
        "missed on line 13",
        "missed on line 14",
      ],
      "chi: run-time paths": [
        "missed on line 13",
        "missed on line 14",
      ],
      "chi: wrapper of a wrapper": [
        "GET:/users -> list after {o}",
      ],
      "chi: wrapper, a changed path": [
        "GET:/users -> list after {s}",
      ],
      "chi: wrapper, a generic method": [
        "GET:/users -> list",
      ],
      "chi: wrapper, a group": [
        "GET:/api/users -> list",
      ],
      "chi: wrapper, a handler object": [
        "GET:/users -> none after {s}",
      ],
      "chi: wrapper, a helper": [
        "GET:/users -> list after {s}",
      ],
      "chi: wrapper, a route of its own": [
        "GET:/health -> show",
        "GET:/users -> list",
      ],
      "chi: wrapper, a run-time path": [
        "missed on line 15",
      ],
      "chi: wrapper, another handler": [
        "GET:/users -> list",
      ],
      "chi: wrapper, another path": [
        "GET:/users -> list after {s}",
      ],
      "chi: wrapper, embedded": [
        "GET:/users -> list",
      ],
      "chi: wrapper, key lookups": [],
      "chi: wrapper, middleware first": [
        "GET:/users -> list",
      ],
      "chi: wrapper, more arguments": [
        "GET:/constant -> list",
        "GET:/described -> list",
        "GET:/flag -> list",
        "GET:/options -> list",
        "GET:/permissions -> list",
      ],
      "chi: wrapper, never used": [],
      "chi: wrapper, no router": [
        "POST:/users -> list",
      ],
      "chi: wrapper, one method used": [
        "GET:/users -> list",
      ],
      "chi: wrapper, routers in a map": [
        "GET:/users -> list after {s.routers}",
      ],
      "chi: wrapper, two servers": [
        "GET:/orders -> show after {s.router}",
        "GET:/users -> list after {s.router}",
      ],
      "echo: group": [
        "GET:/api/users -> list",
        "GET:/users -> show",
      ],
      "echo: helper, called twice": [
        "GET:/api/orders -> show",
        "GET:/api/users -> list",
      ],
      "echo: helper, never called": [
        "missed on line 10",
      ],
      "echo: run-time end beside a parameter": [
        "GET:/users/ -> show before {os.Getenv()}",
        "GET:/users/{id} -> list",
      ],
      "echo: run-time end beside the same start": [
        "GET:/users/ -> list",
        "GET:{/users/{os.Getenv()}} -> show before {os.Getenv()}",
      ],
      "echo: run-time group": [
        "GET:/users -> list after {group}",
      ],
      "echo: run-time group, empty path": [
        "GET:/ -> list after {group}",
        "missed on line 12",
        "missed on line 13",
      ],
      "echo: run-time paths": [
        "missed on line 12",
        "missed on line 13",
      ],
      "echo: wrapper of a wrapper": [
        "GET:/users -> list after {o}",
      ],
      "echo: wrapper, a changed path": [
        "GET:/users -> list after {s}",
      ],
      "echo: wrapper, a generic method": [
        "GET:/users -> list",
      ],
      "echo: wrapper, a group": [
        "GET:/api/users -> list",
      ],
      "echo: wrapper, a handler object": [
        "GET:/users -> none after {s}",
      ],
      "echo: wrapper, a helper": [
        "GET:/users -> list after {s}",
      ],
      "echo: wrapper, a route of its own": [
        "GET:/health -> show",
        "GET:/users -> list",
      ],
      "echo: wrapper, a run-time path": [
        "missed on line 14",
      ],
      "echo: wrapper, another handler": [
        "GET:/users -> list",
      ],
      "echo: wrapper, another path": [
        "GET:/users -> list after {s}",
      ],
      "echo: wrapper, embedded": [
        "GET:/users -> list",
      ],
      "echo: wrapper, key lookups": [],
      "echo: wrapper, middleware first": [
        "GET:/users -> show",
      ],
      "echo: wrapper, more arguments": [
        "GET:/constant -> list",
        "GET:/described -> list",
        "GET:/flag -> list",
        "GET:/options -> list",
        "GET:/permissions -> list",
      ],
      "echo: wrapper, never used": [],
      "echo: wrapper, no router": [
        "POST:/users -> list",
      ],
      "echo: wrapper, one method used": [
        "GET:/users -> list",
      ],
      "echo: wrapper, routers in a map": [
        "GET:/users -> list after {s.routers}",
      ],
      "echo: wrapper, two servers": [
        "GET:/orders -> show after {s.router}",
        "GET:/users -> list after {s.router}",
      ],
      "fiber: group": [
        "GET:/api/users -> list",
        "GET:/users -> show",
      ],
      "fiber: helper, called twice": [
        "GET:/api/orders -> show",
        "GET:/api/users -> list",
      ],
      "fiber: helper, never called": [
        "missed on line 10",
      ],
      "fiber: run-time end beside a parameter": [
        "GET:/users/ -> show before {os.Getenv()}",
        "GET:/users/{id} -> list",
      ],
      "fiber: run-time end beside the same start": [
        "GET:/users/ -> list",
        "GET:{/users/{os.Getenv()}} -> show before {os.Getenv()}",
      ],
      "fiber: run-time group": [
        "GET:/users -> list after {group}",
      ],
      "fiber: run-time group, empty path": [
        "GET:/ -> list after {group}",
        "missed on line 12",
        "missed on line 13",
      ],
      "fiber: run-time paths": [
        "missed on line 12",
        "missed on line 13",
      ],
      "fiber: wrapper of a wrapper": [
        "GET:/users -> list after {o}",
      ],
      "fiber: wrapper, a changed path": [
        "GET:/users -> list after {s}",
      ],
      "fiber: wrapper, a generic method": [
        "GET:/users -> list",
      ],
      "fiber: wrapper, a group": [
        "GET:/api/users -> list",
      ],
      "fiber: wrapper, a handler object": [
        "GET:/users -> none after {s}",
      ],
      "fiber: wrapper, a helper": [
        "GET:/users -> list after {s}",
      ],
      "fiber: wrapper, a route of its own": [
        "GET:/health -> show",
        "GET:/users -> list",
      ],
      "fiber: wrapper, a run-time path": [
        "missed on line 14",
      ],
      "fiber: wrapper, another handler": [
        "GET:/users -> list",
      ],
      "fiber: wrapper, another path": [
        "GET:/users -> list after {s}",
      ],
      "fiber: wrapper, embedded": [
        "GET:/users -> list",
      ],
      "fiber: wrapper, key lookups": [],
      "fiber: wrapper, middleware first": [
        "GET:/users -> list",
      ],
      "fiber: wrapper, more arguments": [
        "GET:/constant -> list",
        "GET:/described -> list",
        "GET:/flag -> list",
        "GET:/options -> list",
        "GET:/permissions -> list",
      ],
      "fiber: wrapper, never used": [],
      "fiber: wrapper, no router": [
        "POST:/users -> list",
      ],
      "fiber: wrapper, one method used": [
        "GET:/users -> list",
      ],
      "fiber: wrapper, routers in a map": [
        "GET:/users -> list after {s.routers}",
      ],
      "fiber: wrapper, two servers": [
        "GET:/orders -> show after {s.router}",
        "GET:/users -> list after {s.router}",
      ],
      "gin: group": [
        "GET:/api/users -> list",
        "GET:/users -> show",
      ],
      "gin: helper, called twice": [
        "GET:/api/orders -> show",
        "GET:/api/users -> list",
      ],
      "gin: helper, never called": [
        "missed on line 10",
      ],
      "gin: run-time end beside a parameter": [
        "GET:/users/ -> show before {os.Getenv()}",
        "GET:/users/{id} -> list",
      ],
      "gin: run-time end beside the same start": [
        "GET:/users/ -> list",
        "GET:{/users/{os.Getenv()}} -> show before {os.Getenv()}",
      ],
      "gin: run-time group": [
        "GET:/users -> list after {group}",
      ],
      "gin: run-time group, empty path": [
        "GET:/ -> list after {group}",
        "missed on line 12",
        "missed on line 13",
      ],
      "gin: run-time paths": [
        "missed on line 12",
        "missed on line 13",
      ],
      "gin: wrapper of a wrapper": [
        "GET:/users -> list after {o}",
      ],
      "gin: wrapper, a changed path": [
        "GET:/users -> list after {s}",
      ],
      "gin: wrapper, a generic method": [
        "GET:/users -> list",
      ],
      "gin: wrapper, a group": [
        "GET:/api/users -> list",
      ],
      "gin: wrapper, a handler object": [
        "GET:/users -> none after {s}",
      ],
      "gin: wrapper, a helper": [
        "GET:/users -> list after {s}",
      ],
      "gin: wrapper, a route of its own": [
        "GET:/health -> show",
        "GET:/users -> list",
      ],
      "gin: wrapper, a run-time path": [
        "missed on line 14",
      ],
      "gin: wrapper, another handler": [
        "GET:/users -> list",
      ],
      "gin: wrapper, another path": [
        "GET:/users -> list after {s}",
      ],
      "gin: wrapper, embedded": [
        "GET:/users -> list",
      ],
      "gin: wrapper, key lookups": [],
      "gin: wrapper, middleware first": [
        "GET:/users -> list",
      ],
      "gin: wrapper, more arguments": [
        "GET:/constant -> list",
        "GET:/described -> list",
        "GET:/flag -> list",
        "GET:/options -> list",
        "GET:/permissions -> list",
      ],
      "gin: wrapper, never used": [],
      "gin: wrapper, no router": [
        "POST:/users -> list",
      ],
      "gin: wrapper, one method used": [
        "GET:/users -> list",
      ],
      "gin: wrapper, routers in a map": [
        "GET:/users -> list after {s.routers}",
      ],
      "gin: wrapper, two servers": [
        "GET:/orders -> show after {s.router}",
        "GET:/users -> list after {s.router}",
      ],
    }
  `);
});
