import type { SourceLanguage } from "@0xsarwagya/ontoly-compiler";
import { JAVASCRIPT_SOURCE_EXTENSIONS, TYPESCRIPT_SOURCE_EXTENSIONS } from "@0xsarwagya/ontoly-typescript";

const JAVASCRIPT_MANIFESTS = ["package.json", "tsconfig.json", "jsconfig.json"];

// The languages the default compiler passes analyze, then common languages no frontend handles.
export const SOURCE_LANGUAGES: readonly SourceLanguage[] = [
  { language: "typescript", extensions: TYPESCRIPT_SOURCE_EXTENSIONS, manifests: JAVASCRIPT_MANIFESTS, isSupported: true },
  { language: "javascript", extensions: JAVASCRIPT_SOURCE_EXTENSIONS, manifests: JAVASCRIPT_MANIFESTS, isSupported: true },
  {
    language: "python",
    extensions: [".py"],
    manifests: ["pyproject.toml", "setup.py", "setup.cfg", "requirements*.txt"],
    isSupported: true,
  },
  { language: "go", extensions: [".go"], manifests: ["go.mod"], isSupported: true },
  unsupportedLanguage("java", [".java"]),
  unsupportedLanguage("kotlin", [".kt", ".kts"]),
  unsupportedLanguage("scala", [".scala"]),
  unsupportedLanguage("csharp", [".cs"]),
  unsupportedLanguage("c", [".c", ".h"]),
  unsupportedLanguage("cpp", [".cpp", ".cc", ".cxx", ".hpp"]),
  unsupportedLanguage("rust", [".rs"]),
  unsupportedLanguage("ruby", [".rb"]),
  unsupportedLanguage("php", [".php"]),
  unsupportedLanguage("swift", [".swift"]),
  unsupportedLanguage("dart", [".dart"]),
];

function unsupportedLanguage(language: string, extensions: readonly string[]): SourceLanguage {
  return { language, extensions, manifests: [], isSupported: false };
}
