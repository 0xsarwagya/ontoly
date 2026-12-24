import type { CallResolution } from "@0xsarwagya/ontoly-core";
import type { PythonCall, PythonClass, PythonProject } from "@0xsarwagya/ontoly-python";
import { PossibleCallFinder } from "./possible-calls";
import { type PythonNameResolver } from "./resolution";
import { type PythonType, type PythonTypeInference, type TypeCandidates } from "./type-inference";

interface CalleeCandidates extends TypeCandidates {
  readonly receivers: readonly PythonType[];
}

const RECEIVER_ROOTS = new Set(["self", "cls"]);

/** Decides which repository function or method a call reaches. */
export class PythonCallResolver {
  private readonly callees = new Map<PythonCall, CalleeCandidates | undefined>();
  private readonly possibleCalls: PossibleCallFinder;

  constructor(
    project: PythonProject,
    private readonly names: PythonNameResolver,
    private readonly types: PythonTypeInference,
  ) {
    this.possibleCalls = new PossibleCallFinder(project);
  }

  callTargetId(call: PythonCall): string | undefined {
    const callee = this.findCallee(call);
    if (!callee?.isComplete) return undefined;
    const targetIds = new Set(callee.types.map((type) => type.kind === "callable" ? type.callable.id : undefined));
    return targetIds.size === 1 ? [...targetIds][0] : undefined;
  }

  classifyCall(call: PythonCall): CallResolution | undefined {
    if (this.callTargetId(call)) return "resolved";
    if (this.isRepositoryCall(call)) return "unresolved";
    return this.possibleCalls.mayCallRepository(call) ? "possible" : undefined;
  }

  // True when the callee or its receiver is known to be from the repository, so a missing edge is a gap.
  private isRepositoryCall(call: PythonCall): boolean {
    if (this.callTargetId(call)) return true;
    const callee = this.findCallee(call);
    if (!callee) return false;
    if (callee.types.length > 0) return !callee.types.every((type) => type.kind === "class");
    const isOnSelf = RECEIVER_ROOTS.has(call.reference?.root ?? "");
    return callee.receivers.some((receiver) => this.isMissingMember(receiver, call.methodName, isOnSelf));
  }

  // `Class()` creates, not calls; an inherited or injected member may come from outside the repository.
  private isMissingMember(receiver: PythonType, name: string | undefined, isOnSelf: boolean): boolean {
    if (receiver.kind === "module" || (receiver.kind === "class" && !isOnSelf)) return true;
    if (receiver.kind !== "instance" && receiver.kind !== "class") return false;
    return name !== undefined
      && !this.types.findMember(receiver.cls, name)
      && !this.inheritsFromOutsideRepository(receiver.cls);
  }

  private inheritsFromOutsideRepository(cls: PythonClass): boolean {
    return this.names.linearizeAncestors(cls).includes(undefined);
  }

  private findCallee(call: PythonCall): CalleeCandidates | undefined {
    if (!this.callees.has(call)) this.callees.set(call, this.inferCallee(call));
    return this.callees.get(call);
  }

  private inferCallee(call: PythonCall): CalleeCandidates | undefined {
    const context = call.scopeId === undefined ? undefined : this.types.contextOf(call.scopeId);
    const { reference } = call;
    if (!context || !reference) return undefined;
    if (call.methodName === undefined) return { ...this.types.evaluate(reference, context), receivers: [] };
    const receiver = this.types.evaluate({ root: reference.root, path: reference.path.slice(0, -1) }, context);
    const members = this.types.evaluate(reference, context);
    // Calling what a property returns also runs the property, which is the method the call names.
    const isReplaced = this.types.isReplacedMember(reference, context.scope);
    const property = isReplaced ? undefined : this.findCalledProperty(receiver, call.methodName);
    return { ...(property ?? members), receivers: receiver.types };
  }

  private findCalledProperty(receiver: TypeCandidates, name: string): TypeCandidates | undefined {
    const [type] = receiver.types;
    if (receiver.types.length !== 1 || type?.kind !== "instance") return undefined;
    const member = this.types.findMember(type.cls, name);
    if (member?.kind !== "method") return undefined;
    return { types: [{ kind: "callable", callable: member.method }], isComplete: receiver.isComplete };
  }
}
