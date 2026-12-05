import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDoctorPassing } from "../src/cli";
import { checkInstallDrift } from "../src/install-drift";

const REPOSITORY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CLI_VERSION = "2.0.0";

describe("doctor install drift", () => {
  let home: string;

  beforeEach(() => {
    home = join(mkdtempSync(join(tmpdir(), "ontoly-install-drift-")), "home");
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");
    vi.stubEnv("CODEX_HOME", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dirname(home), { recursive: true, force: true });
  });

  it("warns when an ontoly on PATH runs another version", async () => {
    const searchPath = [installOntoly("nvm", "1.9.0"), installOntoly("brew", CLI_VERSION)].join(delimiter);

    const [installs] = await checkInstallDrift(CLI_VERSION, searchPath);

    expect(installs?.check).toEqual({
      name: "ontoly installs",
      ok: false,
      message: `${join("~", "nvm", "bin", "ontoly")} 1.9.0, ${join("~", "brew", "bin", "ontoly")} 2.0.0; this CLI is 2.0.0.`,
      severity: "warning",
    });
  });

  it("passes when every install on PATH matches this CLI", async () => {
    const searchPath = [installOntoly("nvm", CLI_VERSION), installOntoly("brew", CLI_VERSION)].join(delimiter);

    const [installs] = await checkInstallDrift(CLI_VERSION, searchPath);

    expect(installs?.check.ok).toBe(true);
  });

  it("recommends the npm beside each drifted install", async () => {
    const nvmBin = installOntoly("nvm", "1.9.0");
    writeFileSync(join(nvmBin, "npm"), "");

    const [installs] = await checkInstallDrift(CLI_VERSION, nvmBin);

    expect(installs?.recommendation).toBe(`Install ontoly 2.0.0 everywhere: ${join("~", "nvm", "bin", "npm")} i -g @0xsarwagya/ontoly-cli@2.0.0.`);
  });

  it("lists an install reached through two PATH entries once", async () => {
    const nvmBin = installOntoly("nvm", CLI_VERSION);
    symlinkSync(nvmBin, join(home, "alias"), "junction");

    const [installs] = await checkInstallDrift(CLI_VERSION, [nvmBin, join(home, "alias")].join(delimiter));

    expect(installs?.check.message).toBe(`${join("~", "nvm", "bin", "ontoly")} 2.0.0; all match this CLI.`);
  });

  it.skipIf(process.platform === "win32")("reads the version of a shim by running it", async () => {
    const shimBin = join(home, "shims");
    mkdirSync(shimBin, { recursive: true });
    writeFileSync(join(shimBin, "ontoly"), "#!/bin/sh\necho 'ontoly 1.0.0'\n");
    chmodSync(join(shimBin, "ontoly"), 0o755);

    const [installs] = await checkInstallDrift(CLI_VERSION, shimBin);

    expect(installs?.check.message).toBe("~/shims/ontoly 1.0.0; this CLI is 2.0.0.");
  });

  it("warns when installed skills need a newer CLI", async () => {
    installSkill("architecture-review", "99.0.0");

    const [, skills] = await checkInstallDrift(CLI_VERSION, "");

    expect(skills?.check).toEqual({
      name: "ontoly skills",
      ok: false,
      message: `${join("~", ".claude", "skills")} 0/1 valid; some need Ontoly 99.0.0, this CLI is 2.0.0.`,
      severity: "warning",
    });
  });

  it("passes installed skills that fit this CLI", async () => {
    installSkill("architecture-review");

    const [, skills] = await checkInstallDrift(CLI_VERSION, "");

    expect(skills?.check.message).toBe(`${join("~", ".claude", "skills")} 1/1 valid.`);
  });

  it("skips the skills check when no user-level skills directory exists", async () => {
    const findings = await checkInstallDrift(CLI_VERSION, "");

    expect(findings.map((finding) => finding.check.name)).toEqual(["ontoly installs"]);
  });

  it("does not fail doctor for a failed warning check", () => {
    expect(isDoctorPassing([{ name: "ontoly installs", ok: false, message: "drift", severity: "warning" }])).toBe(true);
  });

  function installOntoly(prefixName: string, version: string): string {
    const packageRoot = join(home, prefixName, "lib", "node_modules", "@0xsarwagya", "ontoly-cli");
    const binDirectory = join(home, prefixName, "bin");
    mkdirSync(join(packageRoot, "dist"), { recursive: true });
    mkdirSync(binDirectory, { recursive: true });
    writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "@0xsarwagya/ontoly-cli", version }));
    writeFileSync(join(packageRoot, "dist", "cli.js"), "");
    symlinkSync(join(packageRoot, "dist", "cli.js"), join(binDirectory, "ontoly"));
    return binDirectory;
  }

  function installSkill(name: string, minimumOntolyVersion?: string): void {
    const target = join(home, ".claude", "skills", name);
    cpSync(join(REPOSITORY_ROOT, "skills", name), target, { recursive: true });
    if (minimumOntolyVersion) {
      const skillPath = join(target, "SKILL.md");
      const content = readFileSync(skillPath, "utf8");
      writeFileSync(skillPath, content.replace(/ontoly\.min\.version: "[^"]*"/, `ontoly.min.version: "${minimumOntolyVersion}"`));
    }
  }
});
