import { expect, test } from "bun:test";
import type { EnumType } from "../../loaders/index.ts";
import { enumText } from "./enumText.ts";

const enumOf = (values: Record<string, bigint>): EnumType => ({ kind: "enum", name: "options", size: 4n, declared: null, values: Object.entries(values).map(([name, value]) => ({ name, value })) });
const textsOf = (values: Record<string, bigint>, ...numbers: bigint[]) => numbers.map((number) => enumText(enumOf(values), number, 32));

test("a number that is several options has all their names, and one with an option that nobody names has none", () => {
  expect(textsOf({ NONE: 0n, READ: 1n, WRITE: 2n, RUN: 4n }, 0n, 2n, 6n, 9n)).toEqual(["NONE", "WRITE", "WRITE | RUN", null]);
});

test("a number that is not in a list of choices is not two of them", () => {
  expect(textsOf({ NEW: 1n, ALWAYS: 2n, EXISTING: 3n, OPEN: 4n, CUT: 5n }, 3n, 6n, 7n)).toEqual(["EXISTING", null, null]);
  // The next number after a list can have the bits of two choices, also when the list is only a part.
  expect(textsOf({ A: 0n, B: 1n, C: 2n }, 3n)).toEqual([null]);
  expect(textsOf({ A: 0n, B: 1n, C: 2n, D: 3n, E: 4n }, 5n)).toEqual([null]);
  expect(textsOf({ A: 1n, B: 2n, C: 3n, D: 4n, E: 5n, F: 6n, G: 7n, H: 8n }, 9n)).toEqual([null]);
  expect(textsOf({ STOP: 0x10n, ASK: 0x20n, WARN: 0x30n, TELL: 0x40n, TOP: 0x1000n }, 0x50n, 0x1040n)).toEqual([null, "TELL | TOP"]);
});

test("a list of choices can be next to options, and a name for all the options does not join them", () => {
  // As MessageBox has its buttons, its icon and its options.
  expect(textsOf({ OK: 0n, CANCEL: 1n, RETRY: 2n, YES: 3n, STOP: 0x10n, ASK: 0x20n, WARN: 0x30n, TOP: 0x40000n }, 0x33n, 0x40021n)).toEqual(["YES | WARN", "CANCEL | ASK | TOP"]);
  expect(textsOf({ A: 1n, B: 2n, C: 4n, ALL: 0xf07n }, 3n, 0xf07n)).toEqual(["A | B", "ALL"]);
});

test("the sign of a value does not count", () => {
  expect(textsOf({ DENIED: -5n, FIRST: -0x80000000n, LAST: 1n }, 0xfffffffbn, 0x80000000n)).toEqual(["DENIED", "FIRST"]);
});
