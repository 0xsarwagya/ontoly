import { posix } from "node:path";
import { findCalledName, type CallResolution } from "@0xsarwagya/ontoly-core";
import type { GoCall, GoProject } from "@0xsarwagya/ontoly-go";
import type { GoResolver } from "./resolution";

/** Tells which calls reach repository code. One written on an outside package, such as `fmt.Println()`, has no resolution. */
export function createCallClassifier(
  project: GoProject,
  resolver: GoResolver,
): (callIndex: number) => CallResolution | undefined {
  const functionNames = new Set(project.functions.map((declaration) => declaration.name));
  const methodNames = new Set(project.methods.map((method) => findCalledName(method.name)));
  const methodKeys = new Set(project.methods.map((method) => packageKey(method.file, findCalledName(method.name))));

  return (callIndex) => {
    const call = project.calls[callIndex];
    if (!call) return undefined;
    const isInstantiated = isInstantiatedCall(call);
    switch (resolver.resolveCallee(callIndex).kind) {
      case "function":
      case "method":
        return "resolved";
      case "interfaceMethod":
        return "unresolved";
      // The grammar reads `pkg.Name[T](x)` alike for a call and a conversion.
      case "undecided":
        return isInstantiated ? findPossibleCall(callIndex, call) : "unresolved";
      // A function held in another package's variable: `pkg.Handler()`.
      case "packageValue":
        return call.receiverName === undefined ? undefined : "unresolved";
      // An outside type can be an interface that a repository type implements, such as `io.Closer`.
      case "external":
      // A field can hold a function or method of the repository.
      case "field":
        return findPossibleCall(callIndex, call);
      case "unknown": {
        const isDeclaredNearby = call.methodName !== undefined && methodKeys.has(packageKey(call.file, call.methodName));
        return isDeclaredNearby ? "unresolved" : findPossibleCall(callIndex, call);
      }
      default:
        return undefined;
    }
  };

  // The target is unknown, but the repository declares the called name.
  function findPossibleCall(callIndex: number, call: GoCall): CallResolution | undefined {
    const calledName = findCalledName(call.calleeName ?? "");
    if (!calledName) return undefined;
    const isBareName = call.receiverName === undefined;
    // Methods need a receiver and take no type arguments.
    const canBeMethod = !isBareName && !isInstantiatedCall(call);
    const isDeclared = functionNames.has(calledName) || (canBeMethod && methodNames.has(calledName));
    const canReachIt = isBareName ? resolver.hasDotImports(call.file) : !resolver.startsOutside(callIndex);
    return isDeclared && canReachIt ? "possible" : undefined;
  }
}

/** `store.Load[int](1)`, unlike `stores["a"].Load(1)`. */
function isInstantiatedCall({ calleeName, expression }: GoCall): boolean {
  return calleeName !== undefined && expression.startsWith(`${calleeName}[`);
}

function packageKey(file: string, name: string | undefined): string {
  return `${posix.dirname(file)}\0${name}`;
}
