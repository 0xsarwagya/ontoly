import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import type { DoctorCheck } from "@0xsarwagya/ontoly-compiler";
import { compareVersions, userSkillsRoots, validateInstalledOntolySkills, type SkillValidationReport } from "./skills";

const CLI_PACKAGE_NAME = "@0xsarwagya/ontoly-cli";
const INSTALLS_CHECK_NAME = "ontoly installs";
const SKILLS_CHECK_NAME = "ontoly skills";
const MAX_PACKAGE_SEARCH_DEPTH = 3;
const VERSION_SPAWN_TIMEOUT_MS = 1_500;

export interface DoctorFinding {
  readonly check: DoctorCheck;
  readonly recommendation: string | null;
}

interface OntolyInstall {
  readonly path: string;
  readonly version: string | null;
}

/** Warning-level checks that the ontoly installs on PATH and the user-level Ontoly skills fit this CLI. */
export async function checkInstallDrift(cliVersion: string, searchPath: string): Promise<readonly DoctorFinding[]> {
  const skillsFinding = await checkInstalledSkills(cliVersion);
  const installsFinding = checkOntolyInstalls(cliVersion, findOntolyInstalls(searchPath));
  return skillsFinding ? [installsFinding, skillsFinding] : [installsFinding];
}

function findOntolyInstalls(searchPath: string): readonly OntolyInstall[] {
  const installsByTarget = new Map<string, OntolyInstall>();
  for (const directory of new Set(searchPath.split(delimiter).filter(Boolean))) {
    const binPath = join(directory, "ontoly");
    const binTarget = resolveRealPath(binPath);
    if (binTarget !== undefined && !installsByTarget.has(binTarget)) {
      installsByTarget.set(binTarget, { path: binPath, version: readInstalledVersion(binPath, binTarget) });
    }
  }
  return [...installsByTarget.values()];
}

function resolveRealPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function readInstalledVersion(binPath: string, binTarget: string): string | null {
  const manifestPaths = [
    ...listAncestorDirectories(dirname(binTarget)).map((directory) => join(directory, "package.json")),
    // npm on Windows puts shims beside node_modules instead of linking them.
    join(dirname(binPath), "node_modules", CLI_PACKAGE_NAME, "package.json"),
  ];
  for (const manifestPath of manifestPaths) {
    const version = readCliManifestVersion(manifestPath);
    if (version !== undefined) {
      return version;
    }
  }
  return spawnVersion(binPath);
}

function listAncestorDirectories(directory: string): readonly string[] {
  const directories = [directory];
  while (directories.length < MAX_PACKAGE_SEARCH_DEPTH) {
    directories.push(dirname(directories.at(-1) ?? directory));
  }
  return directories;
}

function readCliManifestVersion(manifestPath: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { readonly name?: string; readonly version?: string };
    return manifest.name === CLI_PACKAGE_NAME ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

// Shims such as Volta's or asdf's do not resolve to the package, so ask the binary itself.
function spawnVersion(binPath: string): string | null {
  const result = spawnSync(binPath, ["--version"], { encoding: "utf8", timeout: VERSION_SPAWN_TIMEOUT_MS });
  return /^ontoly (\S+)/.exec(result.stdout ?? "")?.[1] ?? null;
}

function checkOntolyInstalls(cliVersion: string, installs: readonly OntolyInstall[]): DoctorFinding {
  if (installs.length === 0) {
    return { check: createWarningCheck(INSTALLS_CHECK_NAME, true, "No ontoly on PATH."), recommendation: null };
  }

  const listing = installs.map((install) => `${formatHomePath(install.path)} ${install.version ?? "unknown version"}`).join(", ");
  const isEveryInstallCurrent = installs.every((install) => install.version === cliVersion);
  if (isEveryInstallCurrent) {
    return { check: createWarningCheck(INSTALLS_CHECK_NAME, true, `${listing}; all match this CLI.`), recommendation: null };
  }
  return {
    check: createWarningCheck(INSTALLS_CHECK_NAME, false, `${listing}; this CLI is ${cliVersion}.`),
    recommendation: recommendInstallAlignment(cliVersion, installs),
  };
}

function recommendInstallAlignment(cliVersion: string, installs: readonly OntolyInstall[]): string {
  const knownVersions = installs.flatMap((install) => (install.version === null ? [] : [install.version]));
  const targetVersion = [cliVersion, ...knownVersions].sort(compareVersions).at(-1) ?? cliVersion;
  const commands = installs
    .filter((install) => install.version !== targetVersion)
    .map((install) => formatInstallCommand(install.path, targetVersion));
  if (commands.length === 0) {
    return `Upgrade this ontoly to ${targetVersion} to match the installs on PATH.`;
  }
  return `Install ontoly ${targetVersion} everywhere: ${commands.join("; ")}.`;
}

function formatInstallCommand(binPath: string, version: string): string {
  const npmPath = join(dirname(binPath), "npm");
  const npm = existsSync(npmPath) ? formatHomePath(npmPath) : "npm";
  return `${npm} i -g ${CLI_PACKAGE_NAME}@${version}`;
}

async function checkInstalledSkills(cliVersion: string): Promise<DoctorFinding | undefined> {
  const skillsRoots = userSkillsRoots().filter((skillsRoot) => existsSync(skillsRoot));
  if (skillsRoots.length === 0) {
    return undefined;
  }

  const reports = await validateInstalledOntolySkills({ cliVersion });
  if (reports.length === 0) {
    const message = `No Ontoly skills in ${skillsRoots.map(formatHomePath).join(", ")}.`;
    return { check: createWarningCheck(SKILLS_CHECK_NAME, true, message), recommendation: null };
  }

  const summary = reports
    .map((report) => `${formatHomePath(report.skillsRoot)} ${report.validSkills}/${report.totalSkills} valid`)
    .join(", ");
  const isEveryReportClean = reports.every((report) => report.status === "PASS" && report.issues.length === 0);
  if (isEveryReportClean) {
    return { check: createWarningCheck(SKILLS_CHECK_NAME, true, `${summary}.`), recommendation: null };
  }

  const requiredVersion = findNewestRequiredVersion(reports, cliVersion);
  const requirement = requiredVersion === undefined ? "" : `; some need Ontoly ${requiredVersion}, this CLI is ${cliVersion}`;
  const upgradeAdvice = requiredVersion === undefined ? [] : [`Upgrade ontoly to ${requiredVersion} or newer for the installed skills.`];
  return {
    check: createWarningCheck(SKILLS_CHECK_NAME, false, `${summary}${requirement}.`),
    recommendation: [
      ...upgradeAdvice,
      "Run ontoly skills validate --global for details; reinstall outdated skills with npx skills add 0xsarwagya/ontoly -g.",
    ].join(" "),
  };
}

function findNewestRequiredVersion(reports: readonly SkillValidationReport[], cliVersion: string): string | undefined {
  return reports
    .flatMap((report) => report.skills.map((skill) => skill.minimumOntolyVersion))
    .filter((minimumVersion) => compareVersions(minimumVersion, cliVersion) > 0)
    .sort(compareVersions)
    .at(-1);
}

function createWarningCheck(name: string, ok: boolean, message: string): DoctorCheck {
  return { name, ok, message, severity: "warning" };
}

function formatHomePath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}
