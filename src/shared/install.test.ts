import { expect, test } from "bun:test";
import { buildEmulator, installContainers, installOnLinux, installZig, type System } from "./install.ts";

const system = (platform: string, arch: string, ...commands: string[]): System => ({ platform, arch, has: (command) => commands.includes(command) });

test("zig comes from Homebrew, or from its own page for this processor", () => {
  expect(installZig(system("darwin", "arm64", "brew"))).toBe("brew install zig");
  expect(installZig(system("darwin", "x64"))).toContain("/zig-x86_64-macos-0.17.1.tar.xz |");
  expect(installZig(system("linux", "arm64", "apt"))).toContain("/zig-aarch64-linux-0.17.1.tar.xz |");
});

test("a package of Linux comes from what this Linux has", () => {
  expect(installOnLinux("bubblewrap", system("linux", "x64", "dnf"))).toBe("sudo dnf install bubblewrap");
  expect(installContainers(system("linux", "x64", "pacman"))).toBe("sudo pacman -S podman");
  expect(installContainers(system("linux", "x64"))).toBe("sudo apt install podman");
  expect(installContainers(system("darwin", "arm64", "brew"))).toBe("brew install --cask docker-desktop");
});

test("the emulator needs Rust first when it is not there", () => {
  expect(buildEmulator("/gander", system("linux", "x64", "cargo"))).toBe("(cd /gander && cargo build --release --locked)");
  expect(buildEmulator("/gander", system("linux", "x64"))).toStartWith("curl -fsSL https://sh.rustup.rs | sh && ");
});
