import { expect, test } from "bun:test";
import { readSignature } from "./signatures.ts";

/** Each type with those that it is made of, as in `pointer * of const of Shape`. */
function read(name: string) {
  const found = readSignature(name);
  if (!found) return null;
  const { hasObject, hasResultPlace, returns, parameters, variadic, types } = found;
  const text = (id: typeof returns): string => {
    if (id === null) return "void";
    const type = types.get(id);
    if (type.kind === "function") return `function(${type.parameters.map(text).join(", ")}) of ${text(type.returns)}`;
    if (type.kind === "array") return `array ${type.counts.join(" ")} of ${text(type.of)}`;
    return type.kind === "pointer" ? `${type.syntax} of ${text(type.of)}` : type.kind === "qualified" ? `${type.qualifier} of ${text(type.of)}` : type.kind === "alias" ? `${type.name} of ${text(type.of)}` : `${type.name}`;
  };
  return { hasObject, hasResultPlace, returns: text(returns), parameters: parameters.map(text), variadic };
}

// The types are those that llvm-undname writes.
test("a name of Microsoft has all the types of a function, and its object is the first parameter", () => {
  expect(read("?copyTo@Shape@@QEAA?AULarge@@PEAUPoint@@@Z")).toEqual({ hasObject: true, hasResultPlace: true, returns: "Large", parameters: ["* of Shape", "* of Point"], variadic: false });
  expect(read("?area@Square@gfx@@UEBAHXZ")).toEqual({ hasObject: true, hasResultPlace: false, returns: "int", parameters: ["* of const of gfx::Square"], variadic: false });
  expect(read("??0Shape@?A0x12345678@@QEAA@HZZ")).toEqual({ hasObject: true, hasResultPlace: false, returns: "void", parameters: ["* of `anonymous namespace'::Shape", "int"], variadic: true });
  expect(read("?f@@YAP6AHH@ZQEAY03$$CBHP8Shape@@EAAXXZW4Color@@AEB_K$$QEAM@Z")).toEqual({
    hasObject: false, hasResultPlace: false, returns: "* of function(int) of int", variadic: false,
    parameters: ["const of * of const of array 4 of int", "void (__cdecl Shape::*)(void)", "Color", "& of const of unsigned long long", "&& of float"],
  });
  expect(read("?mul@Vec@@QEAA?AT__m128@@T__m256i@@T__m64@@@Z")).toMatchObject({ hasResultPlace: false, returns: "__m128 of array 4 of float", parameters: ["* of Vec", "__m256i of array 8 of float", "__m64"] });
});

test("a name does not always say if the caller gives a place for the result", () => {
  expect(read("?mix@Shape@@SA?AUPoint@@MPEAV1@PEAU2@@Z")).toMatchObject({ hasResultPlace: null, returns: "Point", parameters: ["float", "* of Shape", "* of Point"] }); // a small one is in rax
  // The source says `auto`.
  expect(read("??$as@UBox@@@Shape@@QEBA?A_PXZ")).toMatchObject({ hasResultPlace: null, returns: "auto" });
  expect(read("??R<lambda_1>@@QEBA?A?<auto>@@H@Z")).toMatchObject({ hasResultPlace: null, parameters: ["* of const of <lambda_1>", "int"] });
  expect(read("?slot@Shape@@QEAAP81@EAAXXZH@Z")).toMatchObject({ hasResultPlace: null, returns: "void (__cdecl Shape::*)(void)" }); // from 8 to 24 bytes
  expect(read("?create@Shape@@QEBA@AEBUBox@@@Z")).toMatchObject({ hasResultPlace: null, returns: "auto", parameters: ["* of const of Shape", "& of const of Box"] });
});

test("other names have no signature, also damaged ones", () => {
  // The third one moves the object first, and the fourth one has another convention.
  for (const name of ["main", "_ZN5Shape4growEv", "?area@Square@@W7EBAHXZ", "?g@@YQXN@Z", "?count@@3HA", "??_7Square@@6B@", "?", "?area@Shape@@UEBAHXZmore", "?f@@YA?AUA\nint@@XZ", "?f@@YAXUA\nconstructor@@H@Z", `?f@@YAX${"PEA".repeat(100_000)}H@Z`]) expect(readSignature(name)).toBeNull();
  // Each parameter has the one before two times.
  const huge = `?f@@YAX${Array.from({ length: 9 }, (_, i) => (i === 0 ? "PEAH" : `P6AX${`${i - 1}`.repeat(9)}@Z`)).join("")}@Z`;
  expect(readSignature(huge)).toBeNull();
});
