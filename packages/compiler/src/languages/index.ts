import { basename, extname } from "node:path";
import { compareCodeUnits } from "@0xsarwagya/ontoly-core";
import type { LanguageInventory, LanguageSupport, SourceLanguage } from "../types";

/** One entry per language that has files, most files first. */
export function detectSourceLanguages(
  files: readonly string[],
  sourceLanguages: readonly SourceLanguage[],
): readonly LanguageInventory[] {
  const languageByExtension = new Map(
    sourceLanguages.flatMap((source) => source.extensions.map((extension) => [extension, source] as const)),
  );
  const fileCounts = new Map<SourceLanguage, number>();

  for (const file of files) {
    const source = languageByExtension.get(extname(file).toLowerCase());
    if (source) {
      fileCounts.set(source, (fileCounts.get(source) ?? 0) + 1);
    }
  }

  return [...fileCounts]
    .map(([source, fileCount]) => ({
      language: source.language,
      files: fileCount,
      isSupported: source.isSupported,
      manifest: findShallowestManifest(files, source.manifests),
    }))
    .sort((left, right) => right.files - left.files || compareCodeUnits(left.language, right.language));
}

export function gradeLanguageSupport(languages: readonly LanguageInventory[]): LanguageSupport {
  const supportedLanguageCount = languages.filter((entry) => entry.isSupported).length;

  if (supportedLanguageCount === 0) {
    return "none";
  }

  return supportedLanguageCount === languages.length ? "supported" : "partial";
}

function findShallowestManifest(files: readonly string[], manifests: readonly string[]): string | null {
  const patterns = manifests.map(convertManifestToPattern);
  const countPathDepth = (file: string): number => file.split("/").length;

  return files
    .filter((file) => patterns.some((pattern) => pattern.test(basename(file))))
    .reduce<string | null>(
      (shallowest, file) => (shallowest === null || countPathDepth(file) < countPathDepth(shallowest) ? file : shallowest),
      null,
    );
}

function convertManifestToPattern(manifest: string): RegExp {
  const escaped = manifest.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\*/g, ".*")}$`);
}
