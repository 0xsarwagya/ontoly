import { describe, expect, it } from "vitest";
import { formatQueryResult } from "../src/cli";

const CALLERS = {
  callers: [
    { id: "method:src/device.service.ts:DeviceService.assign", type: "Method", file: "src/device.service.ts" },
    { id: "fn:qa/harness/assign.mjs:runAssign", type: "Function", file: "qa/harness/assign.mjs" },
  ],
};

describe("query output", () => {
  it("labels a caller from a configured test path as a test", () => {
    expect(formatQueryResult("callers", CALLERS, ["qa"])).toContain("Function fn:qa/harness/assign.mjs:runAssign (test)");
  });

  it("leaves a caller from a source file unlabelled", () => {
    expect(formatQueryResult("callers", CALLERS, ["qa"]).split("\n")[0]).toBe("Method method:src/device.service.ts:DeviceService.assign");
  });
});
