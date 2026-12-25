import { analyzeGoProject } from "@0xsarwagya/ontoly-go";
import { expect, it, vi } from "vitest";
import { GoResolver } from "../src/resolution";
import { GoRouterWrappers } from "../src/router-wrappers";

const HOLDERS = 50;

function createWrappers(source: string) {
  const project = analyzeGoProject({
    root: "/test",
    files: ["main.go"],
    sourceProvider: () => `package main\n\nimport "github.com/gin-gonic/gin"\n\n${source}\n`,
  });
  const resolver = new GoResolver(project);
  const wrappers = new GoRouterWrappers(project, resolver);
  const findHeldFramework = (typeName: string) =>
    wrappers.findHeldFramework(resolver.resolveType({ text: typeName, file: "main.go", localTypes: [] }))?.name;
  return { resolver, findHeldFramework };
}

it.each([
  ["a router at the end", "*gin.Engine", "gin"],
  ["no router", "string", undefined],
])("looks at the fields of each linked type once, with %s", (_, lastType, framework) => {
  const types = Array.from({ length: HOLDERS }, (_, index) =>
    `type holder${index} struct{ next ${index === HOLDERS - 1 ? lastType : `*holder${index + 1}`} }`).join("\n");
  const { resolver, findHeldFramework } = createWrappers(types);
  const findStruct = vi.spyOn(resolver, "findStruct");

  const frameworks = Array.from({ length: HOLDERS * 10 }, (_, call) => findHeldFramework(`holder${call % HOLDERS}`));

  expect([new Set(frameworks), findStruct.mock.calls.length <= HOLDERS + 1]).toEqual([new Set([framework]), true]);
});

it.each([
  ["first", ["left", "right", "leaf"]],
  ["last", ["leaf", "right", "left"]],
])("finds the router of types that hold each other, asked for the holder %s", (_, typeNames) => {
  const { findHeldFramework } = createWrappers(
    "type left struct{ right *right; engine *gin.Engine }\ntype right struct{ leaf *leaf; left *left }\ntype leaf struct{ right *right }",
  );

  expect(typeNames.map(findHeldFramework)).toEqual(["gin", "gin", "gin"]);
});

it("finds no router in types that hold each other without one", () => {
  const { findHeldFramework } = createWrappers("type left struct{ right *right }\ntype right struct{ left *left }\ntype server struct{ left *left; engine *gin.Engine }");

  expect(["left", "right", "server"].map(findHeldFramework)).toEqual([undefined, undefined, "gin"]);
});
