import { describe, expect, it } from "vitest";
import {
  createEdgeId,
  createSoftwareGraph,
  type SoftwareGraphEdge,
  type SoftwareGraphNode,
} from "@0xsarwagya/ontoly-core";
import { analyzeSemanticCoverage, formatCoverageHuman } from "../src/index";

describe("semantic coverage analyzer", () => {
  it("reports complete coverage for connected semantic graph regions", () => {
    const graph = graphFrom({
      nodes: [
        node("class:src/users.service.ts:UsersService", "Class", "UsersService"),
        node("service:src/users.service.ts:UsersService", "Service", "UsersService"),
        node("class:src/users.controller.ts:UsersController", "Class", "UsersController"),
        node("controller:src/users.controller.ts:UsersController", "Controller", "UsersController"),
        node("method:src/users.controller.ts:UsersController.live", "Method", "UsersController.live"),
        node("route:GET:/users/live", "Route", "GET:/users/live", { method: "GET", path: "/users/live" }),
        node("mod:src/users.module.ts:UsersModule", "Module", "UsersModule", { framework: "NestJS", moduleKind: "nestjs" }),
      ],
      edges: [
        edge("REFERENCES", "service:src/users.service.ts:UsersService", "class:src/users.service.ts:UsersService"),
        edge("REFERENCES", "controller:src/users.controller.ts:UsersController", "class:src/users.controller.ts:UsersController"),
        edge("MOUNTS", "controller:src/users.controller.ts:UsersController", "route:GET:/users/live"),
        edge("HANDLES", "route:GET:/users/live", "method:src/users.controller.ts:UsersController.live"),
        edge("DECLARES", "mod:src/users.module.ts:UsersModule", "controller:src/users.controller.ts:UsersController"),
        edge("PROVIDES", "mod:src/users.module.ts:UsersModule", "service:src/users.service.ts:UsersService"),
        edge("INJECTS", "class:src/users.controller.ts:UsersController", "service:src/users.service.ts:UsersService"),
      ],
    });

    const report = analyzeSemanticCoverage(graph);
    const services = report.metrics.find((metric) => metric.id === "services");
    const controllers = report.metrics.find((metric) => metric.id === "controllers");
    const routes = report.metrics.find((metric) => metric.id === "routes");
    const di = report.metrics.find((metric) => metric.id === "dependencyInjection");

    expect(services?.coverage).toBe(100);
    expect(controllers?.coverage).toBe(100);
    expect(routes?.coverage).toBe(100);
    expect(di?.coverage).toBe(100);
    expect(formatCoverageHuman(report)).toContain("Software Graph Coverage");
  });

  it("diagnoses routes without handlers and package DI targets", () => {
    const graph = graphFrom({
      nodes: [
        node("pkg:@src/context", "Package", "@src/context", { external: true }),
        node("class:src/users.controller.ts:UsersController", "Class", "UsersController"),
        node("controller:src/users.controller.ts:UsersController", "Controller", "UsersController"),
        node("route:GET:/users", "Route", "GET:/users", { method: "GET", path: "/users" }),
      ],
      edges: [
        edge("REFERENCES", "controller:src/users.controller.ts:UsersController", "class:src/users.controller.ts:UsersController"),
        edge("INJECTS", "class:src/users.controller.ts:UsersController", "pkg:@src/context"),
      ],
    });

    const report = analyzeSemanticCoverage(graph);

    expect(report.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(expect.arrayContaining([
      "SEMANTIC_ROUTE_WITHOUT_HANDLER",
      "SEMANTIC_INVALID_DI_TARGET",
    ]));
  });
});

describe("call resolution coverage", () => {
  const graph = graphFrom({
    nodes: [
      node("mod:src/orders.ts", "Module", "src/orders.ts", {
        language: "typescript",
        callSites: { candidates: 4, resolved: 3, unresolved: [{ line: 7, callee: "this.store.save" }] },
      }),
      node("script:jobs/run.py", "Script", "jobs/run.py", {
        language: "python",
        callSites: { candidates: 2, resolved: 2, unresolved: [] },
      }),
    ],
    edges: [],
  });
  const report = analyzeSemanticCoverage(graph);
  const callsMetric = (id: string) => report.metrics.find((metric) => metric.id === id);

  it("counts resolved call sites per language", () => {
    expect(callsMetric("callsTypeScript")?.coverage).toBe(75);
  });

  it("lists unresolved call sites as file:line callee", () => {
    expect(callsMetric("callsTypeScript")?.missingEntities).toEqual(["src/orders.ts:7 this.store.save"]);
  });
});

describe("route declaration coverage", () => {
  const graph = graphFrom({
    nodes: [
      node("script:app.py", "Script", "app.py", {
        routeDeclarations: { declared: 2, missing: [{ line: 9, declaration: "@router.get" }] },
      }),
      node("class:app.py:Users", "Class", "Users"),
      node("method:app.py:Users.list", "Method", "Users.list"),
      node("route:GET:/users", "Route", "GET:/users", { method: "GET", path: "/users" }),
    ],
    edges: [
      edge("MOUNTS", "class:app.py:Users", "route:GET:/users"),
      edge("HANDLES", "route:GET:/users", "method:app.py:Users.list"),
    ],
  });
  const routes = analyzeSemanticCoverage(graph).metrics.find((metric) => metric.id === "routes");

  it("lowers the figure for a declared route that is not in the graph", () => {
    expect(routes?.coverage).toBe(50);
  });

  it("lists the missed declaration as file:line decorator", () => {
    expect(routes?.missingEntities).toEqual(["app.py:9 @router.get"]);
  });
});

it("counts registrations without a known path as missed routes", () => {
  const graph = graphFrom({
    nodes: [node("mod:routes.go", "Module", "routes.go", { language: "go", routeDeclarations: { declared: 2, missing: [{ line: 7, declaration: "r.GET" }, { line: 9, declaration: "r.GET" }] } })],
    edges: [],
  });

  const routes = analyzeSemanticCoverage(graph).metrics.find((metric) => metric.id === "routes");

  expect(routes).toMatchObject({ total: 2, covered: 0, missingEntities: ["routes.go:7 r.GET", "routes.go:9 r.GET"] });
});

function graphFrom(input: {
  readonly nodes: readonly SoftwareGraphNode[];
  readonly edges: readonly SoftwareGraphEdge[];
}) {
  return createSoftwareGraph({
    repository: { root: "/repo", name: "repo" },
    nodes: input.nodes,
    edges: input.edges,
    diagnostics: [],
    fileCount: 1,
  });
}

function node(
  id: string,
  type: SoftwareGraphNode["type"],
  name: string,
  metadata?: SoftwareGraphNode["metadata"],
): SoftwareGraphNode {
  return {
    id,
    type,
    name,
    metadata,
  };
}

function edge(
  type: SoftwareGraphEdge["type"],
  from: string,
  to: string,
): SoftwareGraphEdge {
  return {
    id: createEdgeId(type, from, to),
    type,
    from,
    to,
  };
}
