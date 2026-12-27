import { expect, test } from "bun:test";

import { startEmulator } from "../../src/emulator/index.ts";
import { makeCase, readList, RUNS } from "./cases.ts";
import { emulate } from "./emulate.ts";

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();

test.skipIf(!isBuilt)("each instruction does in the emulator what it did on a real processor", async () => {
  const runs = readList().flatMap((listed) => Array.from({ length: RUNS }, (_, run) => ({ listed, run })));
  const results = await emulate(runs.map(({ listed, run }) => makeCase(listed, run)));
  expect(runs.flatMap(({ listed, run }, i) => (results[i] === listed.results[run] ? [] : [listed.text]))).toEqual([]);
}, 180_000);
