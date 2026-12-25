import { describe, expect, it } from "vitest";
import { compileSources } from "./compile-sources";

// The parser replaces its objects for syntax nodes as memory fills up. That needs many files and a fresh process,
// so this test stays alone in its file.
describe("Python star imports in a large project", () => {
  it("reads the export list of every module in a large project", () => {
    const EXPORTING_MODULE = `
def helper(): pass
class Task:
    version = "0"
    def run(self, a, b=1):
        x = a
        y = self.go(x, b)
        return y
__all__ = ["helper"]
`;
    const groups = Array.from({ length: 400 }, (_, index) => [
      [`app${index}.py`, `from old${index} import *\nfrom new${index} import *\ndef run():\n    helper()\n`],
      [`new${index}.py`, EXPORTING_MODULE],
      [`old${index}.py`, "def helper(): pass\n"],
    ]);
    // Both modules supply the name, so an edge means that one export list was lost.
    expect(compileSources(Object.fromEntries(groups.flat())).edgesOf("CALLS").filter((edge) => edge.endsWith("-> helper"))).toEqual([]);
  });
});
