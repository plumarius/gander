// PROTOTYPE. What the loader says of a file, without the engine: the decoder cannot read ARM64 yet.
import { loadMacho } from "./macho.ts";
const { image, misfits, notes } = loadMacho(await Bun.file(process.argv[2]!).bytes());
console.log(JSON.stringify({ file: process.argv[2]!.split("/").at(-1), ...notes, symbols: image.symbols.length, pointers: image.pointers.length, imports: image.imports.slice(0, 4).map(({ name, from, slots }) => [name, from, slots.length]), misfits: Object.fromEntries(misfits) }, (_, value) => (typeof value === "bigint" ? value.toString(16) : value)));
