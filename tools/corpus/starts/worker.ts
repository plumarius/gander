import { openDecoder } from "../../../src/decoder/index.ts";
import { analyzeImage, Emulation } from "../../../src/engine/index.ts";
import { loadImage, readDebugInfo } from "../../../src/loaders/index.ts";

const bytes = await Bun.file(process.argv[2]!).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const { image } = loaded;
const open = analyzeImage(await openDecoder(), image, await readDebugInfo(image, bytes), bytes);
// Any function does, because the start runs before it. One without a name says nothing about its arguments.
const named = new Set(image.symbols.map(({ address }) => address));
const anyone = image.codeExtents.find(({ start }) => start !== image.entry && !named.has(start));
if (!anyone) throw new Error("all its functions have names");
const emulation = await Emulation.start(open, anyone.start, []);
if ("problem" in emulation) throw new Error(emulation.problem);
emulation.target.close();
console.log(JSON.stringify(emulation.failedConstructors.map(({ why }) => why)));
