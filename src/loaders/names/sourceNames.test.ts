import { expect, test } from "bun:test";
import { readPrototypes, withSourceNames } from "./sourceNames.ts";

/** Some of the expected ones come from llvm-cxxfilt and rustfilt, without their parameters. */
const read = (name: string) => withSourceNames([{ name }])[0]!.sourceName;

test("a function of C++ has its class and no parameters, as in debug information", () => {
  expect(read("_ZNK5Shape4areaEv")).toBe("Shape::area");
  expect(read("_Znwm")).toBe("operator new");
  expect(read("_ZNSt6vectorIiSaIiEE9push_backEOi")).toBe("std::vector<int, std::allocator<int>>::push_back");
  expect(read("_Z6largerIiET_S0_S0_")).toBe("larger<int>");
  expect(read("_ZTV5Shape")).toBe("vtable for Shape");
  expect(read("_ZThn16_N6Square4areaEv")).toBe("non-virtual thunk to Square::area()");
});

test("both schemes of Rust are read, without the hash", () => {
  expect(read("_ZN4core3ptr67drop_in_place$LT$alloc..vec..Vec$LT$addr2line..LineSequence$GT$$GT$17heed59bc1ee5f3f46E")).toBe("core::ptr::drop_in_place<alloc::vec::Vec<addr2line::LineSequence>>");
  expect(read("_ZN71_$LT$Test$u20$$u2b$$u20$$u27$static$u20$as$u20$foo..Bar$LT$Test$GT$$GT$3bar17h930b740aa94f1d3aE")).toBe("<Test + 'static as foo::Bar<Test>>::bar");
  expect(read("_RNvNtCs36exNd4r35g_3std5panic14SHOULD_CAPTURE")).toBe("std::panic::SHOULD_CAPTURE");
});

test("a part or a copy of a function does not get the name of the whole one", () => {
  expect(read("_ZN6Square4growEPKS_.cold")).toBe("Square::grow.cold");
  expect(read("_ZN6__tsanL9MapRodataEPcm.constprop.0")).toBe("__tsan::MapRodata.constprop.0");
  expect(read("_ZN3foo3barEv.part.0.isra.1.cold.12")).toBe("foo::bar.part.0.isra.1.cold.12");
  expect(read("_ZNSs7_M_copyEPcPKcm@GLIBCXX_3.4")).toBe("std::string::_M_copy@GLIBCXX_3.4");
});

test("what is not such a name stays as it is", () => {
  for (const name of ["main", "", "_Z", "_ZeroRange", "_Reset", "_ZN", "_ZN5Sha", "_ZN99999999999999999999a17h0123456789abcdefE", "_Z\u00e9", `_Z${"N".repeat(200_000)}`, `_ZN${"1aI".repeat(50_000)}`]) expect(read(name)).toBe(name);
});

test("the name of a function of C++ says its class and its parameters, and sometimes that it is a method", () => {
  const prototype = (name: string) => readPrototypes([name]).get(name);
  expect(prototype("_ZNK5Shape4areaEv")).toEqual({ scope: "Shape", proof: "method", hasResultPlace: null, parameters: [] });
  expect(prototype("_ZN3gfx5ShapeC2EiPKS0_")).toEqual({ scope: "gfx::Shape", proof: "constructor", hasResultPlace: null, parameters: ["int", "gfx::Shape const*"] });
  expect(prototype("_Z4drawR5ShapeSt3mapIicEPFviES_z")).toEqual({ scope: "", proof: null, hasResultPlace: null, parameters: ["Shape&", "std::map<int, char>", "void (*)(int)", "Shape", "..."] });
  expect(prototype("_ZNSs7_M_copyEPcPKcm@GLIBCXX_3.4")).toMatchObject({ scope: "std::string", proof: null });
  expect(prototype("_ZNH5Shape4growERS_i")).toMatchObject({ scope: "Shape", parameters: ["Shape&", "int"] }); // `grow(this Shape &, int)` of C++23
  expect(prototype("_ZZ4readI3RowEvR6CursorIT_EENKUlRS2_E_clIS1_IS0_EEEDaS5_")).toBeUndefined(); // the function inside of `[](auto &row) {}`
  // A copy can have other parameters. The others are not functions of C++, or they first move the object.
  for (const name of ["_ZN5Shape4growEv.constprop.0", "_ZN5Shape4growEv.cold", "_ZThn16_N6Square4areaEv", "_ZTV5Shape", "_ZN4core3ptr4drop17heed59bc1ee5f3f46E", "main"]) expect(prototype(name)).toBeUndefined();
  expect(prototype("_Z4tmplILi3EEl3FooIXltT_Li2EEEPN3gfx3RecE")).toBeUndefined(); // `Foo<3 < 2>` has no pair for its bracket
});

test("the names of Microsoft are as in the source, without the types of a function", () => {
  expect(read("?area@Square@@UEBAHXZ")).toBe("Square::area");
  expect(read("??1?$Box@PEAUShape@@@gfx@@QEAA@XZ")).toBe("gfx::Box<Shape *>::~Box<Shape *>");
  expect(read("?area@Square@@W7EBAHXZ")).toBe("Square::area`adjustor{8}'");
  expect(read("??_7Square@@6BShape@@@")).toBe("Square::`vftable'{for `Shape'}");
  expect(read("??_7Square@@6BPart@@Shape@@@")).toBe("Square::`vftable'{for `Part'}");
  expect(read("??_R0?AVShape@@@8")).toBe("Shape `RTTI Type Descriptor'");
  expect(read("?run@?$Call@$$A6AHPEAUShape@@@Z@@QEAAXXZ")).toBe("Call<int (Shape *)>::run");
  // All of these are inside another function.
  expect(read("?count@?1??next@Shape@@QEAAHXZ@4HA")).toBe("Shape::next()::count");
  expect(read("?last@?1???$add@UShape@@@@YAXPEAUShape@@@Z@4HA")).toBe("add<Shape>()::last");
  expect(read("?count@?1??f@@YAP6AHH@ZXZ@4HA")).toBe("f()::count"); // it returns a pointer to a function
  expect(read("?a@?1???$?6$$A6AXH@Z@Shape@@QEAAXXZ@4HA")).toBe("Shape::operator<<<void __cdecl(int)>()::a");
  expect(read("?f@?A0x12345678@?A0x12345679@@YAHXZ")).toBe("`anonymous namespace'::`anonymous namespace'::f");
  expect(read("?last@?1???RShape@@QEAAHH@Z@4HA")).toBe("Shape::operator()()::last");
  for (const name of ["?", "??", "?area", "?area@Shape@@UEBAHXZmore", "??@0123456789abcdef0123456789abcdef@", "??_C@_05CJBACGMB@hello?$AA@", `?f@@YAX${"PEA".repeat(100_000)}H@Z`]) expect(read(name)).toBe(name);
});

test("a name of Microsoft also says if a function has an object, and a place for its result", () => {
  const prototype = (name: string) => readPrototypes([name]).get(name);
  expect(prototype("?copyTo@Shape@@QEAA?AULarge@@PEAUPoint@@@Z")).toEqual({ scope: "Shape", proof: "method", hasResultPlace: true, parameters: ["Point*"] });
  expect(prototype("?add@Shape@gfx@@SA_JPEAUPoint@@AEBU3@QEA_K@Z")).toEqual({ scope: "gfx::Shape", proof: "static", hasResultPlace: false, parameters: ["Point*", "Point const&", "unsigned long long* const"] });
  expect(prototype("??0Shape@?A0x12345678@@QEAA@HZZ")).toEqual({ scope: "(anonymous namespace)::Shape", proof: "constructor", hasResultPlace: false, parameters: ["int", "..."] });
  expect(prototype("?mul@Vec@@QEAA?AT__m128@@PEAUShape@@@Z")).toMatchObject({ hasResultPlace: false }); // it is in xmm0
  expect(prototype("?origin@@YA?AUPoint@@XZ")).toEqual({ scope: "", proof: "static", hasResultPlace: null, parameters: [] }); // a small one is in rax
  expect(prototype("??$as@UBox@@@Shape@@QEBA?A_PXZ")).toMatchObject({ scope: "Shape", proof: "method", hasResultPlace: "afterObject" }); // the source says `auto`
  for (const name of ["?area@Square@@W7EBAHXZ", "?count@@3HA", "??_7Square@@6B@"]) expect(prototype(name)).toBeUndefined();
});

test("a name made to break the demangler does not hide the others", () => {
  // Each `a` has two of the one before, so 16 of them stand for 2 MB of text, and 40 for more than any memory.
  const huge = (parts: number) => `_Z1fI1aIiiE${Array.from({ length: parts }, (_, at) => `1aI${`S${(2 * at + 1).toString(36).toUpperCase()}_`.repeat(2)}E`).join("")}EvT_`;
  const deep = `_Z1f${"P".repeat(300_000)}i`;
  expect(withSourceNames(["_Znwm", deep, huge(16), huge(40), "_ZN5Shape4areaEv"].map((name) => ({ name }))).map(({ sourceName }) => sourceName)).toEqual(["operator new", deep, huge(16), huge(40), "Shape::area"]);
});
