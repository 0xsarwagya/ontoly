import { analyzeSemanticCoverage } from "@0xsarwagya/ontoly-analyzers";
import { buildSoftwareGraphFromMemory } from "@0xsarwagya/ontoly-compiler";
import { describe, expect, it } from "vitest";
import { defaultCompilerPasses } from "../src/passes";

const PYTHON_SOURCE = `from fastapi import APIRouter
from settings import USERS_PATH

router = APIRouter()

@router.get("/orders")
def list_orders():
    return []

@router.get(USERS_PATH)
def list_users():
    return []
`;

const GO_SOURCE = `package main

import (
	"os"

	"github.com/gin-gonic/gin"
)

func list(c *gin.Context) {}

func main() {
	r := gin.New()
	r.GET("/items", list)
	r.GET(os.Getenv("ITEMS_PATH"), list)
	r.POST(os.Getenv("ITEMS_PATH"), list)
}
`;

const GO_TEST_SOURCE = `package main

import (
	"testing"

	"github.com/gin-gonic/gin"
)

func TestList(t *testing.T) {
	r := gin.New()
	for _, tc := range []struct{ path string }{{"/items"}} {
		r.GET(tc.path, list)
	}
}
`;

const { graph } = await buildSoftwareGraphFromMemory({
  files: { "api/app.py": PYTHON_SOURCE, "go.mod": "module example.com/shop\n", "main.go": GO_SOURCE, "main_test.go": GO_TEST_SOURCE },
  passes: defaultCompilerPasses(),
});
const routes = analyzeSemanticCoverage(graph).metrics.find((metric) => metric.id === "routes");

describe("route coverage of a project with Python and Go", () => {
  it("lists the missed routes of both, without those in tests", () => {
    expect(routes?.missingEntities).toEqual(["api/app.py:10 @router.get", "main.go:14 r.GET", "main.go:15 r.POST"]);
  });

  it("counts the routes in the graph and those missed", () => {
    expect([routes?.total, routes?.covered]).toEqual([5, 2]);
  });

  it("adds up the declarations of both", () => {
    expect(routes?.metadata).toMatchObject({ declaredInSource: 5 });
  });
});
