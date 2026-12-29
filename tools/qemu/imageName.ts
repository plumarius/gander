// Writes the name of the image that this version of gander uses.
import { imageName } from "../../src/debugger/qemu/startQemu.ts";

console.log(await imageName());
