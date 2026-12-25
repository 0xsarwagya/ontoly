import { writePath, type GoPathText } from "./router-paths";

/** The call through which each function on the way was entered; a function may be entered from several places. */
export type EnteringCalls = ReadonlyMap<string, number>;

/** What a value is, for one way of entering the functions it passes through. */
export interface Outcome<T> {
  readonly entered: EnteringCalls;
  readonly found: T;
}

/** More ways to reach one value than this are not told apart. */
export const MAX_OUTCOMES = 1_024;
const MAX_PATH_LENGTH = 2_048;
/** Values read for one route; only code that fans out again and again needs more. */
const MAX_STEPS = 5_000;

export const NOT_ENTERED: EnteringCalls = new Map();

/** Remembers what values were traced to, and gives up on those with too many answers. */
export class OutcomeMemo<T extends GoPathText> {
  readonly #known = new Map<string, readonly Outcome<T>[]>();
  readonly #budget: TraceBudget;

  constructor(budget: TraceBudget) {
    this.#budget = budget;
  }

  read(key: string, unresolved: readonly Outcome<T>[], trace: () => readonly Outcome<T>[]): readonly Outcome<T>[] {
    const known = this.#known.get(key);
    if (known) return known;
    if (!this.#budget.takeStep()) return unresolved;

    const cutOffsBefore = this.#budget.cutOffs;
    const outcomes = removeRepeated(trace());
    const isBounded = outcomes.length <= MAX_OUTCOMES
      && outcomes.every(({ found }) => writePath(found).length <= MAX_PATH_LENGTH);
    const kept = isBounded && outcomes.length > 0 ? outcomes : unresolved;
    // A trace that was cut off depends on where it started.
    if (this.#budget.cutOffs === cutOffsBefore) this.#known.set(key, kept);
    return kept;
  }

  clear(): void {
    this.#known.clear();
  }
}

export class TraceBudget {
  #steps = 0;
  #cutOffs = 0;
  readonly #followed = new Set<string>();

  get cutOffs(): number {
    return this.#cutOffs;
  }

  restart(): void {
    this.#steps = 0;
  }

  takeStep(): boolean {
    this.#steps += 1;
    if (this.#steps <= MAX_STEPS) return true;
    this.markCutOff();
    return false;
  }

  markCutOff(): void {
    this.#cutOffs += 1;
  }

  /** Follows a parameter or router unless it is already being followed, as in a function that calls itself. */
  followOnce<T>(key: string, follow: () => readonly T[]): readonly T[] {
    if (this.#followed.has(key)) {
      this.markCutOff();
      return [];
    }
    this.#followed.add(key);
    try {
      return follow();
    } finally {
      this.#followed.delete(key);
    }
  }
}

export function describeEntries(entered: EnteringCalls): string {
  return [...entered].map(([functionId, callIndex]) => `${functionId}=${callIndex}`).sort().join(" ");
}

export function restoreEntry(entered: EnteringCalls, functionId: string, callIndex: number | undefined): EnteringCalls {
  if (entered.get(functionId) === callIndex) return entered;
  const restored = new Map(entered);
  if (callIndex === undefined) restored.delete(functionId);
  else restored.set(functionId, callIndex);
  return restored;
}

/** Undoes the entries that were added on the way to a value, keeping those that lead to it. */
export function restoreEntries(entered: EnteringCalls, inside: EnteringCalls, outside: EnteringCalls): EnteringCalls {
  return [...inside.keys()]
    .filter((functionId) => inside.get(functionId) !== outside.get(functionId))
    .reduce((restored, functionId) => restoreEntry(restored, functionId, outside.get(functionId)), entered);
}

function removeRepeated<T extends GoPathText>(outcomes: readonly Outcome<T>[]): readonly Outcome<T>[] {
  if (outcomes.length < 2) return outcomes;
  const seen = new Map(outcomes.map((outcome) => [describeOutcome(outcome), outcome]));
  return [...seen.values()];
}

function describeOutcome({ entered, found }: Outcome<GoPathText>): string {
  return [found.unresolvedPrefix, found.text, found.unresolvedSuffix, describeEntries(entered)].join("\0");
}
