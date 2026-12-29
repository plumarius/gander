import type { DebugFunction, DebugType, TypeId, TypeTable } from "../../loaders/index.ts";

/** Real types are made of a few others. A damaged file can have one that is made of itself. */
const MAX_PARTS = 1000;

/**
 * A type as C writes it. With `inner`, it is the declaration of that name, because C puts the name in
 * the middle: `int (*callback)(char *)`.
 */
export function typeText(types: TypeTable, id: TypeId | null, inner = "", budget = { parts: MAX_PARTS }): string {
  if (budget.parts-- <= 0) return "...";
  const named = (name: string) => (inner === "" ? name : `${name}${inner.startsWith("[") ? "" : " "}${inner}`);
  if (id === null) return named("void");
  const type = types.get(id);
  switch (type.kind) {
    case "pointer": {
      const target = kindInside(types, type.of);
      const text = `${type.syntax}${inner}`;
      return typeText(types, type.of, target === "array" || target === "function" ? `(${text})` : text, budget);
    }
    case "qualified": {
      // `const` of a pointer is after the star.
      const after = type.of !== null && types.get(type.of).kind === "pointer";
      if (after) return typeText(types, type.of, `${type.qualifier}${inner === "" ? "" : ` ${inner}`}`, budget);
      return `${type.qualifier} ${typeText(types, type.of, inner, budget)}`;
    }
    case "array": return typeText(types, type.of, `${inner}${type.counts.map((count) => `[${count ?? ""}]`).join("")}`, budget);
    case "function": {
      const parameters = type.parameters.map((parameter) => typeText(types, parameter, "", budget));
      if (type.variadic) parameters.push("...");
      return typeText(types, type.returns, `${inner}(${parameters.join(", ")})`, budget);
    }
    case "number": case "alias": case "other": return named(type.name ?? "(unnamed type)");
    case "struct": case "class": case "union": case "enum": return named(type.name ?? `(unnamed ${type.kind})`);
  }
}

/** Without `const`: the brackets of `const char (*)[6]` are there because of the array. */
function kindInside(types: TypeTable, id: TypeId | null): DebugType["kind"] | null {
  for (let left = MAX_PARTS; id !== null && left > 0; left--) {
    const type = types.get(id);
    if (type.kind !== "qualified") return type.kind;
    id = type.of;
  }
  return null;
}

/** A function as C declares it, such as `int main(int argc, char **argv)`. */
export function signatureText(types: TypeTable, { name, returns, results, parameters, variadic }: DebugFunction): string {
  const all = parameters.map((parameter) => typeText(types, parameter.type, parameter.name ?? ""));
  if (variadic) all.push("...");
  const text = `${name ?? "(unnamed function)"}(${all.join(", ")})`;
  // C has no way to write several results, so it is as Go does it.
  return results.length > 1 ? `(${results.map(({ type }) => typeText(types, type)).join(", ")}) ${text}` : typeText(types, returns, text);
}
