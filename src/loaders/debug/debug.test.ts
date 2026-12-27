import { expect, test } from "bun:test";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { address } from "../../shared/index.ts";
import { loadElf } from "../elf/index.ts";
import { readDebugInfo } from "./index.ts";
import type { DebugType, TypeId } from "./types.ts";

// Built from shapes.cpp. The expected values come from llvm-dwarfdump.
const fixture = (name: string) => Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
const shapes = await fixture("shapes.so");

async function read(bytes: Uint8Array) {
  const loaded = loadElf(bytes);
  return loaded.kind === "loaded" ? readDebugInfo(loaded.image, bytes) : null;
}

const functions = [
  { name: "shapes::Square::area", ranges: [{ start: address(0x1360n), size: 11n }], declared: { file: "/src/shapes.cpp", line: 8 } },
  { name: "total", ranges: [{ start: address(0x1370n), size: 15n }], declared: { file: "/src/shapes.cpp", line: 19 } },
  { name: "shapes::(anonymous namespace)::twice", ranges: [{ start: address(0x1380n), size: 9n }], declared: { file: "/src/shapes.cpp", line: 12 } },
];

test("functions have their full name and the line where their code is, and removed ones are left out", async () => {
  const debug = (await read(shapes))!;
  expect(debug.diagnostics).toEqual([]);
  expect([...debug.functions].sort((a, b) => Number(a.ranges[0]!.start - b.ranges[0]!.start))).toMatchObject(functions);
});

test("an address has the line of the code that the compiler moved there", async () => {
  const { lines } = (await read(shapes))!;
  const at = (value: bigint) => lines.at(address(value));
  // `total` has the code of `area` inside it.
  expect([0x1370n, 0x1375n, 0x137bn].map((value) => at(value)?.line)).toEqual([19, 9, 20]);
  expect([at(0x135fn), at(0x1389n)]).toEqual([null, null]); // before and after the code
});

test.each(["shapes-zlib.so", "shapes-zlib-gnu.so", "shapes.debug"])("the debug information of %s is the same", async (name) => {
  const [plain, other] = [await read(shapes), await read(await fixture(name))];
  expect(other!.functions).toEqual(plain!.functions);
  expect(other!.lines.at(address(0x1375n))).toEqual({ file: "/src/shapes.cpp", line: 9 });
});

// Built from shared.c with GCC, and then `dwz` put its types in a partial unit. The number comes from llvm-dwarfdump.
test("a partial unit does not repeat the lines of the unit that it points to", async () => {
  const { lines } = (await read(await fixture("shared.so")))!;
  expect(lines.count).toBe(7);
  expect([0x1021n, 0x1031n].map((at) => lines.at(address(at)))).toEqual([{ file: "/src/shared.c", line: 5 }, { file: "/src/shared.c", line: 9 }]);
});

// Built from units.c, which is compiled twice. The compiler of zig does not make links between units.
test("a type of several units is there once, and two that only look the same stay apart", async () => {
  const { functions, types } = (await read(await fixture("units.so")))!;
  const records = [...types.ids].flatMap((id) => { const type = types.get(id); return type.kind === "struct" ? [type.name] : []; });
  expect(records.sort()).toEqual(["list", "list", "node", "node", "task", "worker"]);

  const target = (id: TypeId | null): DebugType => {
    const type = types.get(id!);
    return type.kind === "pointer" ? target(type.of) : type;
  };
  const parameter = (name: string) => target(functions.find((entry) => entry.name === name)!.parameters[0]!.type);
  expect(parameter("start")).toBe(parameter("stop"));
  // The nodes have the same name, line, and size. Only the type of `value` is different.
  const value = (name: string) => {
    const list = parameter(name);
    const node = list.kind === "struct" ? target(list.members[0]!.type) : null;
    return node?.kind === "struct" ? types.get(node.members[0]!.type!).kind : null;
  };
  expect([value("first_number"), value("first_text")]).toEqual(["number", "pointer"]);
});

test("damaged debug information gives a result or a problem, and never throws", async () => {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "testDamaged.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  expect(error).toBe("");
  expect(Number(out)).toBeGreaterThan(0);
}, 180_000);

test("a variable has its block, and its place when the optimizer moved it", async () => {
  const locals = async (level: number) => (await read(await Bun.file(join(import.meta.dir, `../../../tests/fixtures/core/locals-o${level}`)).bytes()))!;
  const variable = ({ functions }: Awaited<ReturnType<typeof locals>>, owner: string, name: string) => {
    const { parameters, locals } = functions.find((entry) => entry.name === owner)!;
    return [...parameters, ...locals].filter((entry) => entry.name === name);
  };
  const plain = await locals(0);
  expect(variable(plain, "walk", "depth").map(({ scope }) => scope?.length ?? null)).toEqual([null, 1]);
  const fast = await locals(2);
  expect(variable(fast, "walk", "item")[0]!.places[0]!.place.kind).toBe("removedParameter");
  expect(variable(fast, "walk", "depth").at(-1)!.places).toEqual([{ range: null, place: { kind: "constant", value: 99n } }]);
  expect(variable(fast, "fail", "count")[0]!.places[0]!.place.kind).toBe("address"); // only the description that the copies share has it
});
