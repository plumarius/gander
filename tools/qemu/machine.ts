// Makes the virtual machine that runs programs on a Mac without Docker, in src/debugger/qemu/machine/built: `bun tools/qemu/machine.ts`.
// It downloads the kernel and the disk that CI published, or builds them with Docker when nobody published them, and compiles the program that starts them.
//   name    writes only the name of the machine of this version
//   build   builds the image of the machine with Docker, under its name, and does nothing else. CI publishes it
import { chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { machineName, PARTS } from "../../src/debugger/qemu/machine.ts";
import { imageName } from "../../src/debugger/qemu/startQemu.ts";

const QEMU = join(import.meta.dir, "../../src/debugger/qemu");
const SOURCE = join(QEMU, "machine");
const image = await imageName();
const name = await machineName(image);
/** The oldest macOS that Bun works on. */
const TARGET = "arm64-apple-macosx13.0";

/** The registry gives a public image to everybody, with a token that needs no account. Each piece has its hash as its name. */
async function download(folder: string): Promise<boolean> {
  const [, host, repository, tag] = /^([^/]+)\/(.+):(\w+)$/.exec(name)!;
  const asked = await fetch(`https://${host}/token?scope=repository:${repository}:pull`);
  if (!asked.ok) return false;
  const headers = { Authorization: `Bearer ${((await asked.json()) as { token: string }).token}`, Accept: "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json" };
  const found = await fetch(`https://${host}/v2/${repository}/manifests/${tag}`, { headers });
  if (found.status === 401 || found.status === 403 || found.status === 404) return false; // nobody published it
  if (!found.ok) throw new Error(`${host} answers ${found.status} for ${name}`);
  for (const { digest } of ((await found.json()) as { layers: { digest: string }[] }).layers) {
    const layer = await fetch(`https://${host}/v2/${repository}/blobs/${digest}`, { headers });
    if (!layer.ok) throw new Error(`${host} answers ${layer.status} for ${digest}`);
    const bytes = await layer.bytes();
    const hash = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;
    if (hash !== digest) throw new Error(`${digest} of ${name} came with other bytes`);
    await Bun.$`tar -xzf - -C ${folder} < ${bytes}`;
  }
  return true;
}

/** The Dockerfile only sees its own folder, and packages.sh is next to it. */
async function build(more: string[]): Promise<void> {
  const context = await mkdtemp(join(SOURCE, "building-"));
  try {
    await Bun.$`cp ${["Dockerfile", "init.c", "linux.config"].map((file) => join(SOURCE, file))} ${join(QEMU, "packages.sh")} ${context}`;
    if ((await Bun.$`docker image inspect ${image}`.quiet().nothrow()).exitCode !== 0 && (await Bun.$`docker pull ${image}`.quiet().nothrow()).exitCode !== 0) await Bun.$`docker build -t ${image} ${QEMU}`;
    await Bun.$`docker build --platform linux/arm64 --provenance=false --build-arg IMAGE=${image} ${more} ${context}`;
  } finally {
    await rm(context, { recursive: true });
  }
}

async function make(): Promise<void> {
  const built = join(SOURCE, "built");
  const folder = await mkdtemp(join(SOURCE, "building-"));
  try {
    const program = join(folder, PARTS.program);
    await Bun.$`swiftc -O -target ${TARGET} -o ${program} ${join(SOURCE, "machine.swift")}`;
    await Bun.$`codesign --force --sign - --entitlements ${join(SOURCE, "gander-machine.entitlements")} ${program}`.quiet();
    if (!(await download(folder))) {
      console.log(`${name} is not published, so this builds it with Docker. It takes some minutes`);
      await build(["--output", folder]);
    }
    await Bun.write(join(folder, PARTS.name), `${name}\n`);
    await chmod(folder, 0o755);
    await rm(built, { recursive: true, force: true });
  
    await rename(folder, built);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  console.log(`${basename(name)} is in ${built}`);
}

const [command] = Bun.argv.slice(2);
if (command === "name") console.log(name);
else if (command === "build") {
  await build(["-t", name]);
  await build(["-t", `${name}-source`, "--target", "source"]);
} else await make();
