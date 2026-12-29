// Makes the package of gander for this system: `bun run build && bun tools/release/pack.ts`. On Linux, tools/qemu/unpack.sh comes before, and on a Mac with
// Apple silicon, tools/qemu/machine.ts. `--without-machine` tries a package for that Mac when nobody made its virtual machine.
// It is a folder with gander, Bun and the emulator, so it needs nothing else. It is not one program
// (`bun build --compile`), because gander reads many files that are next to its code.
import { chmod, copyFile, cp, mkdir, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { version } from "../../package.json";
import { machineName, PARTS } from "../../src/debugger/qemu/machine.ts";
import { imageName } from "../../src/debugger/qemu/startQemu.ts";

const ROOT = join(import.meta.dir, "../..");
const EMULATOR = "src/emulator/icicle/target/release/gander-emulator";
const image = await imageName();
/** What `gander run` needs without Docker: the files of the image with our QEMU, or a virtual machine with them. A Mac with Intel has none. */
const QEMU = process.platform === "linux" ? { folder: "src/debugger/qemu/unpacked", stamp: "image-name", name: image, maker: "tools/qemu/unpack.sh" }
  : process.arch === "arm64" && !Bun.argv.includes("--without-machine") ? { folder: "src/debugger/qemu/machine/built", stamp: PARTS.name, name: await machineName(image), maker: "bun tools/qemu/machine.ts" } : null;
const name = `gander-${process.platform}-${process.arch}`;
const dist = join(ROOT, "dist");
const folder = join(dist, "gander");

// The usual Bun for x64 needs AVX2, which older processors and some virtual machines do not have.
const bun = Bun.env.GANDER_BUN ?? process.execPath;
if (process.arch === "x64" && !Bun.env.GANDER_BUN) throw new Error("GANDER_BUN must be the baseline Bun for x64");

const copy = async (from: string, to = from) => {
  await mkdir(dirname(join(folder, to)), { recursive: true });
  await copyFile(join(ROOT, from), join(folder, to));
};

/** Tests, and the source of what is already built. */
const isLeftOut = (file: string) => /\.test\.tsx?$/.test(file) || /^src\/emulator\/icicle\/(?!processors\/)/.test(file);

if (!(await Bun.file(join(ROOT, EMULATOR)).exists())) throw new Error(`there is no ${EMULATOR}. Run: bun run build`);
const made = QEMU && (await Bun.file(join(ROOT, QEMU.folder, QEMU.stamp)).text().catch(() => ""));
if (QEMU && made!.trim() !== QEMU.name) throw new Error(`there is no ${QEMU.folder} of this version. Run: ${QEMU.maker}`);
await rm(folder, { recursive: true, force: true });
const files = (await Bun.$`git ls-files -z src`.cwd(ROOT).text()).split("\0").filter((file) => file !== "" && !isLeftOut(file));
for (const file of [...files, EMULATOR, "package.json", "bun.lock", "bunfig.toml", "tsconfig.json", "LICENSE", "README.md"]) await copy(file);
if (QEMU) await cp(join(ROOT, QEMU.folder), join(folder, QEMU.folder), { recursive: true, verbatimSymlinks: true });
await symlink("src/app/gander.sh", join(folder, "gander"));
await copyFile(bun, join(folder, "bun"));
for (const program of ["src/app/gander.sh", "bun", EMULATOR]) await chmod(join(folder, program), 0o755);
await Bun.$`${process.execPath} install --production --frozen-lockfile`.cwd(folder).quiet();

const archive = `${name}.tar.gz`;
await Bun.$`tar -czf ${archive} gander`.cwd(dist);
const hash = new Bun.CryptoHasher("sha256").update(await Bun.file(join(dist, archive)).bytes()).digest("hex");
await Bun.write(join(dist, `${archive}.sha256`), `${hash}  ${archive}\n`);
console.log(`dist/${archive}: gander ${version}, ${(Bun.file(join(dist, archive)).size / 1e6).toFixed(0)} MB`);
