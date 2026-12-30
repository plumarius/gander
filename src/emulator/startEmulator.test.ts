import { expect, test } from "bun:test";
import { startEmulator } from "./startEmulator.ts";

test("without the emulator, the error has the command that builds it", () => {
  expect(startEmulator("/nothing")).toEqual({ problem: expect.stringMatching(/^the emulator is not built\..* Run: .*cargo build --release --locked\)$/) });
});
