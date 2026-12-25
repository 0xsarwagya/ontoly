import { posix } from "node:path";
import type { GoProject, GoValueId } from "@0xsarwagya/ontoly-go";
import { combinePaths, isKnownPath, type GoPathText, type PathJoiner } from "./router-paths";
import { MAX_OUTCOMES, OutcomeMemo, describeEntries, type EnteringCalls, type Outcome } from "./trace-outcomes";
import type { GoValueTracer } from "./value-tracer";

type PathOutcomes = readonly Outcome<GoPathText>[];
type PathPart = GoValueId | GoPathText;

const FORMAT_VERB = /(%[-+# 0]*\d*(?:\.\d+)?[a-zA-Z%])/;
const TEXT_VERBS = new Set(["%s", "%v"]);

const concatenate: PathJoiner = (left, right) => `${left}${right}`;
const joinSegments: PathJoiner = (left, right) => (left === "" || right === "" ? `${left}${right}` : posix.join(left, right));

/** Reads the text of path expressions as far as the source tells it. */
export class GoPathReader {
  readonly #project: GoProject;
  readonly #tracer: GoValueTracer;
  readonly #memo: OutcomeMemo<GoPathText>;

  constructor(project: GoProject, tracer: GoValueTracer) {
    this.#project = project;
    this.#tracer = tracer;
    this.#memo = new OutcomeMemo(tracer.budget);
  }

  read(valueId: GoValueId, entered: EnteringCalls, hops: number): PathOutcomes {
    const value = this.#tracer.findValue(valueId);
    if (value?.kind === "text") return [{ entered, found: { text: value.text } }];
    const unresolved = [{ entered, found: this.#tracer.nameUnresolved(valueId) }];
    if (this.#tracer.isTooFar(hops)) return unresolved;
    return this.#memo.read(`${valueId} ${describeEntries(entered)}`, unresolved, () => this.#trace(valueId, entered, hops + 1));
  }

  #trace(valueId: GoValueId, entered: EnteringCalls, hops: number): PathOutcomes {
    const value = this.#tracer.findValue(valueId);
    if (value?.kind === "concatenation") return this.#readParts(this.#listOperands(valueId), entered, hops, concatenate);
    if (value?.kind === "call") return this.#readCall(value.callIndex, entered, hops);
    if (value?.kind === "parameter") {
      return this.#tracer.readArguments(value, entered, (argument, caller) => this.read(argument, caller, hops));
    }
    const text = this.#tracer.index.findText(valueId);
    if (text === undefined) return [];
    const isField = value?.kind === "selection" && this.#tracer.resolver.resolve(valueId).kind === "field";
    return isField
      ? this.#tracer.readField(value.operand, text, entered, (fieldText, creator) => this.read(fieldText, creator, hops))
      : this.read(text, entered, hops);
  }

  // `a + b + c` reads as `(a + b) + c`.
  #listOperands(concatenation: GoValueId): readonly GoValueId[] {
    const operands: GoValueId[] = [];
    let left = concatenation;
    for (let value = this.#tracer.findValue(left); value?.kind === "concatenation"; value = this.#tracer.findValue(left)) {
      operands.unshift(value.right);
      left = value.left;
    }
    return [left, ...operands];
  }

  #readCall(callIndex: number, entered: EnteringCalls, hops: number): PathOutcomes {
    const callee = this.#tracer.resolver.resolveCallee(callIndex);
    const functionName = callee.kind === "external" ? `${callee.path}.${this.#project.calls[callIndex]?.methodName}` : "";
    const callArguments = this.#project.flow.calls[callIndex]?.arguments ?? [];
    if (functionName === "path.Join") return this.#readParts(callArguments, entered, hops, joinSegments);
    return functionName === "fmt.Sprintf" ? this.#readFormatted(callArguments, entered, hops) : [];
  }

  #readFormatted([format, ...formatted]: readonly GoValueId[], entered: EnteringCalls, hops: number): PathOutcomes {
    if (format === undefined) return [];
    return this.read(format, entered, hops).flatMap((outcome) => {
      const hasPositions = /%[^%a-zA-Z]*[[*]/.test(outcome.found.text);
      if (!isKnownPath(outcome.found) || hasPositions) return [];
      const remaining = [...formatted];
      const parts = outcome.found.text.split(FORMAT_VERB).map((part): PathPart => {
        if (part === "%%") return { text: "%" };
        if (!FORMAT_VERB.test(part)) return { text: part };
        const argument = remaining.shift() ?? 0;
        return TEXT_VERBS.has(part) ? argument : this.#tracer.nameUnresolved(argument);
      });
      return this.#readParts(parts, outcome.entered, hops, concatenate);
    });
  }

  #readParts(parts: readonly PathPart[], entered: EnteringCalls, hops: number, joinPath: PathJoiner): PathOutcomes {
    const start: PathOutcomes = [{ entered, found: { text: "" } }];
    return parts.reduce((outcomes, part) => outcomes.length > MAX_OUTCOMES ? [] : outcomes.flatMap((left) => {
      const rights = typeof part === "number" ? this.read(part, left.entered, hops) : [{ entered: left.entered, found: part }];
      return rights.map((right) => ({
        entered: right.entered,
        found: combinePaths(left.found, right.found, joinPath),
      }));
    }), start);
  }
}
