import { describe, expect, it } from "vitest";
import { findCalledName } from "@0xsarwagya/ontoly-core";

const HUGE_LITERAL_LENGTH = 200_000;
const MAX_MATCH_MS = 100;

describe("called name", () => {
  it.each([
    ["isActionStep", "isActionStep"],
    ["this.mailer.send!", "send"],
    ["mailer[\"send\"]", "send"],
    ["this.#flush", "#flush"],
    ["भेजें", "भेजें"],
    ["mailer[\"send\"]!", "send"],
    ["handlers[index]", undefined],
    ["(create)", undefined],
    ["", undefined],
  ])("finds the name in %s", (callee, name) => {
    expect(findCalledName(callee)).toBe(name);
  });

  it("stays fast on a huge literal receiver", () => {
    const startedAt = performance.now();
    findCalledName(`"${"ab12".repeat(HUGE_LITERAL_LENGTH / 4)}".match`);

    expect(performance.now() - startedAt).toBeLessThan(MAX_MATCH_MS);
  });
});
