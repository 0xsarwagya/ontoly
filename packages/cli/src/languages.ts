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
  defineUnsupportedLanguage("java", [".java"]),
  defineUnsupportedLanguage("kotlin", [".kt", ".kts"]),
  defineUnsupportedLanguage("scala", [".scala"]),
  defineUnsupportedLanguage("csharp", [".cs"]),
  defineUnsupportedLanguage("c", [".c", ".h"]),
  defineUnsupportedLanguage("cpp", [".cpp", ".cc", ".cxx", ".hpp"]),
  defineUnsupportedLanguage("rust", [".rs"]),
  defineUnsupportedLanguage("ruby", [".rb"]),
  defineUnsupportedLanguage("php", [".php"]),
  defineUnsupportedLanguage("swift", [".swift"]),
  defineUnsupportedLanguage("dart", [".dart"]),
];

function defineUnsupportedLanguage(language: string, extensions: readonly string[]): SourceLanguage {
  return { language, extensions, manifests: [], isSupported: false };
}
