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
  expect(textsOf({ IDLE: 1n, RUN: 8n, DONE: 13n }, 9n)).toEqual([null]);
  expect(textsOf({ STOP: 0x10n, ASK: 0x20n, WARN: 0x30n, TELL: 0x40n, TOP: 0x1000n }, 0x50n, 0x1040n)).toEqual([null, "TELL | TOP"]);
});

test("a list of choices can be next to options, and a name for all the options does not join them", () => {
  // As MessageBox has its buttons, its icon and its options.
  expect(textsOf({ OK: 0n, CANCEL: 1n, RETRY: 2n, YES: 3n, STOP: 0x10n, ASK: 0x20n, WARN: 0x30n, TOP: 0x40000n }, 0x33n, 0x40021n)).toEqual(["YES | WARN", "CANCEL | ASK | TOP"]);
  expect(textsOf({ A: 1n, B: 2n, C: 4n, ALL: 0xf07n }, 3n, 0xf07n)).toEqual(["A | B", "ALL"]);
});

test("a name for several options is used with other options", () => {
  const rights = { QUERY: 1n, SET: 2n, CREATE: 4n, LIST: 8n, NOTIFY: 0x10n, KEY64: 0x100n, READ: 0x20019n, WRITE: 0x20006n };
  expect(textsOf(rights, 0x20119n, 0x2001fn, 6n, 0x20001n, 0x19n)).toEqual(["READ | KEY64", "READ | WRITE", "SET | CREATE", null, "QUERY | LIST | NOTIFY"]);
  const styles = { BORDER: 0x80n, FRAME: 0x40n, CAPTION: 0xc0n, MENU: 8n, SIZE: 4n, GROUP: 2n, TAB: 1n, MIN: 2n, MAX: 1n, WINDOW: 0xcfn, VISIBLE: 0x1000n };
  expect(textsOf(styles, 0x10cfn, 0x10cbn)).toEqual(["WINDOW | VISIBLE", "TAB | GROUP | MENU | CAPTION | VISIBLE"]);
  // READ has the choice 1, and here the choice is 3.
  expect(textsOf({ ONE: 1n, TWO: 2n, THREE: 3n, A: 0x10n, B: 0x20n, READ: 0x31n }, 0x33n)).toEqual(["THREE | A | B"]);
});

test("the sign of a value does not count", () => {
  expect(textsOf({ DENIED: -5n, FIRST: -0x80000000n, LAST: 1n }, 0xfffffffbn, 0x80000000n)).toEqual(["DENIED", "FIRST"]);
});
