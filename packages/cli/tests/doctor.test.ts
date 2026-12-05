import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { doctorRepository } from "@0xsarwagya/ontoly-compiler";
import { describe, expect, it } from "vitest";
import { SOURCE_LANGUAGES } from "../src/languages";

async function createRepositoryWith(paths: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ontoly-doctor-languages-"));
  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), path.endsWith(".json") ? "{}" : "", "utf8");
  }
  return root;
}

async function outlineDoctorReport(paths: readonly string[]) {
  const report = await doctorRepository(await createRepositoryWith(paths), SOURCE_LANGUAGES);
  return {
    support: report.support,
    isPackageJsonOk: report.checks.find((check) => check.name === "package.json")?.ok,
    languages: report.languages.map((entry) => `${entry.language} ${entry.files} ${entry.manifest}`),
  };
}

describe("doctor language support", () => {
  it("grades a Python repository supported without asking for a package.json", async () => {
    const outline = await outlineDoctorReport(["requirements-dev.txt", "clinic/client.py", "clinic/store.py"]);

    expect(outline).toEqual({ support: "supported", isPackageJsonOk: true, languages: ["python 2 requirements-dev.txt"] });
  });

  it("grades a Go repository supported without asking for a package.json", async () => {
    const outline = await outlineDoctorReport(["go.mod", "cmd/server/main.go"]);

    expect(outline).toEqual({ support: "supported", isPackageJsonOk: true, languages: ["go 1 go.mod"] });
  });

  it("still asks for a package.json when JavaScript has no manifest", async () => {
    const outline = await outlineDoctorReport(["src/index.js"]);

    expect(outline).toEqual({ support: "supported", isPackageJsonOk: false, languages: ["javascript 1 null"] });
  });

  it("grades a repository with an unsupported language partial and ignores data files", async () => {
    const outline = await outlineDoctorReport([
      "package.json",
      "src/index.ts",
      "src/index.test.ts",
      "android/Main.kt",
      "docs/guide.md",
      "fixtures/patient.json",
    ]);

    expect(outline).toEqual({
      support: "partial",
      isPackageJsonOk: true,
      languages: ["typescript 2 package.json", "kotlin 1 null"],
    });
  });

  it("grades a repository with only unsupported languages none", async () => {
    const outline = await outlineDoctorReport(["pom.xml", "src/main/java/App.java"]);

    expect(outline.support).toBe("none");
  });
});
