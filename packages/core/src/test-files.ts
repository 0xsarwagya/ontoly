import { normalizePath } from "./index";

const TEST_FILE_PATTERN = /(^|[/.])(test|tests|spec|__tests__)([/.]|$)|\.(test|spec)\.|_test\.go$/i;
const TEST_QUERY_TERMS = new Set(["test", "tests", "spec", "specs", "e2e"]);

/** Search score taken off a test file's entity: below a source entity it ties or nearly ties with, not a clearly better one. */
export const TEST_FILE_DEMOTION = 80;

/** Whether `file` holds tests: by its name, or under one of the repository's `testPaths`, matched like `exclude`. */
export function isTestFile(file: string | undefined, testPaths: readonly string[] = []): boolean {
  if (!file) {
    return false;
  }
  const path = normalizePath(file);
  return TEST_FILE_PATTERN.test(path) || testPaths.some((testPath) => isPathUnder(path, testPath));
}

/** Whether a search asks for tests, so test files keep their full rank. */
export function isTestQuery(query: string): boolean {
  return TEST_FILE_PATTERN.test(query) || query.toLowerCase().split(/[^a-z0-9]+/).some((term) => TEST_QUERY_TERMS.has(term));
}

function isPathUnder(path: string, testPath: string): boolean {
  const normalized = normalizePath(testPath).replace(/\/$/, "");
  return normalized.includes("/")
    ? path === normalized || path.startsWith(`${normalized}/`)
    : path.split("/").includes(normalized);
}
