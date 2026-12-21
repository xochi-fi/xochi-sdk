/**
 * ABI entry signatures for the drift tests (`abi-drift.test.ts`,
 * `abi-target-drift.test.ts`): everything that changes encoding (name, types,
 * outputs, mutability, event indexing), and nothing else (parameter names and
 * `internalType` are free).
 */

interface AbiParam {
  type: string;
  indexed?: boolean;
  components?: readonly AbiParam[];
}

export interface AbiItem {
  type: string;
  name?: string;
  inputs?: readonly AbiParam[];
  outputs?: readonly AbiParam[];
  stateMutability?: string;
}

function paramType(p: AbiParam): string {
  return p.type.startsWith("tuple")
    ? `(${(p.components ?? []).map(paramType).join(",")})${p.type.slice("tuple".length)}`
    : p.type;
}

/** Everything that changes encoding: name, types, outputs, mutability, event indexing. */
export function signature(item: AbiItem): string | null {
  const inputs = (item.inputs ?? []).map(paramType).join(",");
  switch (item.type) {
    case "function":
      return `function ${String(item.name)}(${inputs}) returns (${(item.outputs ?? []).map(paramType).join(",")}) ${String(item.stateMutability)}`;
    case "event":
      return `event ${String(item.name)}(${(item.inputs ?? []).map((p) => `${paramType(p)}${p.indexed ? " indexed" : ""}`).join(",")})`;
    case "error":
      return `error ${String(item.name)}(${inputs})`;
    default:
      return null;
  }
}

export function signatures(abi: readonly AbiItem[], only?: string): Set<string> {
  return new Set(
    abi
      .filter((item) => only === undefined || item.type === only)
      .map(signature)
      .filter((s): s is string => s !== null),
  );
}
