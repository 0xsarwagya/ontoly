/** The shape of a Go type as written, without pointers: a pointer has the methods and fields of its type. */
export type GoTypeShape =
  | { readonly kind: "named"; readonly qualifier?: string | undefined; readonly name: string }
  | { readonly kind: "list"; readonly element: string }
  | { readonly kind: "channel"; readonly element: string }
  | { readonly kind: "map"; readonly key: string; readonly element: string }
  | { readonly kind: "function"; readonly results: readonly string[] }
  | { readonly kind: "struct"; readonly fields: readonly GoFieldText[] }
  | { readonly kind: "other" };

export interface GoFieldText {
  readonly name: string;
  readonly type: string;
  readonly embedded: boolean;
  readonly tag?: string | undefined;
}

const NAMED_TYPE = /^([\p{L}_][\p{L}\p{N}_]*)(?:\s*\.\s*([\p{L}_][\p{L}\p{N}_]*))?/u;
const CHANNEL_TYPE = /^(?:<-\s*chan|chan\s*<-|chan)\s*(?=[\s(*[<\p{L}_])/u;
const NAMED_RESULT = /^([\p{L}_][\p{L}\p{N}_]*)\s+(\S[\s\S]*)$/u;
const FIELD_NAMES = /^([\p{L}_][\p{L}\p{N}_]*(?:\s*,\s*[\p{L}_][\p{L}\p{N}_]*)*)(?:\s+|(?=\[))(\S[\s\S]*)$/u;
const TYPE_KEYWORDS = new Set(["chan", "func", "interface", "map", "struct"]);
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

export function parseGoType(typeText: string): GoTypeShape {
  const text = typeText.trim().replace(/^[*\s]+/, "");
  if (text.startsWith("(")) return parseGoType(text.slice(1, findClosingBracket(text, 0)));
  if (text.startsWith("[")) return { kind: "list", element: text.slice(findClosingBracket(text, 0) + 1) };
  if (/^map\s*\[/.test(text)) return parseMapType(text);
  if (/^func\s*\(/.test(text)) return parseFunctionType(text);

  if (/^struct\s*\{/.test(text)) return { kind: "struct", fields: parseFields(text) };

  const channel = CHANNEL_TYPE.exec(text);
  if (channel) return { kind: "channel", element: text.slice(channel[0].length) };

  const [, first, second] = NAMED_TYPE.exec(text) ?? [];
  if (!first || TYPE_KEYWORDS.has(first)) return { kind: "other" };
  return second ? { kind: "named", qualifier: first, name: second } : { kind: "named", name: first };
}

function parseMapType(text: string): GoTypeShape {
  const start = text.indexOf("[");
  const end = findClosingBracket(text, start);
  return { kind: "map", key: text.slice(start + 1, end), element: text.slice(end + 1) };
}

function parseFunctionType(text: string): GoTypeShape {
  const result = text.slice(findClosingBracket(text, text.indexOf("(")) + 1).trim();
  if (!result) return { kind: "function", results: [] };
  if (!result.startsWith("(")) return { kind: "function", results: [result] };
  return { kind: "function", results: parseResultTypes(result.slice(1, findClosingBracket(result, 0))) };
}

// In `(a, b T, err error)`, a name without a type takes the type of the next one.
function parseResultTypes(text: string): readonly string[] {
  const entries = splitAtCommas(text);
  const namedTypes = entries.map((entry) => {
    const [, name = "", type] = NAMED_RESULT.exec(entry) ?? [];
    return TYPE_KEYWORDS.has(name) ? undefined : type;
  });
  if (namedTypes.every((type) => type === undefined)) return entries;
  return namedTypes.map((type, index) => type ?? namedTypes.slice(index).find((next) => next !== undefined) ?? "");
}

function parseFields(structText: string): readonly GoFieldText[] {
  const body = structText.slice(structText.indexOf("{") + 1, structText.lastIndexOf("}"));
  return splitOutsideBrackets(removeCommentsAndTags(body), /[;\n]/).flatMap((line): readonly GoFieldText[] => {
    const [, names, type] = FIELD_NAMES.exec(line) ?? [];
    if (names && type) return names.split(",").map((name) => ({ name: name.trim(), type, embedded: false }));
    const shape = parseGoType(line);
    return shape.kind === "named" ? [{ name: shape.name, type: line, embedded: true }] : [];
  });
}

function removeCommentsAndTags(text: string): string {
  return text.replace(/`[^`]*`|"(?:[^"\\\n]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
}

function splitAtCommas(text: string): readonly string[] {
  return splitOutsideBrackets(text, /,/);
}

function splitOutsideBrackets(text: string, separator: RegExp): readonly string[] {
  const entries: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (CLOSING_BRACKETS[text.charAt(index)]) index = findClosingBracket(text, index);
    if (separator.test(text.charAt(index))) {
      entries.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  return [...entries, text.slice(start).trim()].filter((entry) => entry !== "");
}

function findClosingBracket(text: string, start: number): number {
  const opening = text.charAt(start);
  const closing = CLOSING_BRACKETS[opening];
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text.charAt(index) === opening) depth += 1;
    if (text.charAt(index) === closing) depth -= 1;
    if (depth === 0) return index;
  }
  return text.length;
}
