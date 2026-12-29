import { expect, test } from "bun:test";
import { isEndOfText } from "./endOfText.ts";

test.each([
  ["the end of a text", "a profil", "es\0\0\0\0\0\0", true],
  ["a text of its own", "\0\0\0\0\0\0\0\0", "ile\0\0\0\0\0", false],
  ["a number after a text", "a text\0\0", "ile\0\0\0\0\0", false],
  ["a pointer that is not letters", "profiles", "\x10e@\0\0\0\0\0", false],
  ["8 letters of a longer text", "profiles", "profiles", false],
])("%s", (_, before, value, expected) => {
  expect(isEndOfText(Buffer.from(before + value, "latin1"), 8)).toBe(expected);
});
