import { measureTexts } from "./measure.ts";

console.log(JSON.stringify(await measureTexts(process.argv[2]!)));
