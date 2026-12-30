import { arch } from "node:os";

/** What decides how to install a program. `has`: if a command is there. */
export interface System { platform: string; arch: string; has(command: string): boolean }

export const THIS_SYSTEM: System = { platform: process.platform, arch: arch(), has: (command) => Bun.which(command) !== null };

/** The one that CI uses. */
const ZIG = "0.17.1";
/** What installs a package on each kind of Linux. */
const MANAGERS = { apt: "apt install", dnf: "dnf install", pacman: "pacman -S", zypper: "zypper install", apk: "apk add" };

/** The command that installs zig. Most kinds of Linux have an old one, another name for it, or none, so there it comes from its own page. */
export function installZig({ platform, arch, has }: System = THIS_SYSTEM): string {
  if (has("brew")) return "brew install zig";
  const name = `zig-${arch === "arm64" ? "aarch64" : "x86_64"}-${platform === "darwin" ? "macos" : "linux"}-${ZIG}`;
  // scripts/install.sh uses ~/.local/bin too.
  return `mkdir -p ~/.local/zig ~/.local/bin && curl -fL https://ziglang.org/download/${ZIG}/${name}.tar.xz | tar -xJ -C ~/.local/zig --strip-components 1 && ln -sf ~/.local/zig/zig ~/.local/bin/zig`;
}

/** The command that installs a package that has the same name on every Linux. */
export function installOnLinux(name: "bubblewrap" | "podman", { has }: System = THIS_SYSTEM): string {
  const manager = Object.entries(MANAGERS).find(([command]) => has(command));
  return `sudo ${manager ? manager[1] : MANAGERS.apt} ${name}`;
}

export function installContainers(system: System = THIS_SYSTEM): string {
  if (system.platform !== "darwin") return installOnLinux("podman", system);
  return system.has("brew") ? "brew install --cask docker-desktop" : "open https://docs.docker.com/desktop/setup/install/mac-install/";
}

/** The command that builds the emulator in a folder, with Rust first when it is not there. */
export function buildEmulator(folder: string, { has }: System = THIS_SYSTEM): string {
  const build = `(cd ${folder} && cargo build --release --locked)`;
  return has("cargo") ? build : `curl -fsSL https://sh.rustup.rs | sh && . ~/.cargo/env && ${build}`;
}
