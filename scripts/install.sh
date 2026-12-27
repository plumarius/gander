#!/bin/sh
# Installs the last release of gander: curl -fsSL https://raw.githubusercontent.com/plumarius/gander/main/scripts/install.sh | sh
# It writes in ~/.local/share/gander-app and makes the link ~/.local/bin/gander. Run it again to update.
set -eu

# All in a function, so that half of a download runs nothing.
main() {
  case $(uname -s) in
    Darwin) system=darwin ;;
    Linux) system=linux ;;
    *) fail "there is no package for $(uname -s)" ;;
  esac
  case $(uname -m) in
    arm64 | aarch64) processor=arm64 ;;
    x86_64 | amd64) processor=x64 ;;
    *) fail "there is no package for $(uname -m)" ;;
  esac
  # A shell under Rosetta says x86_64 on a Mac with ARM64.
  if [ "$system" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then processor=arm64; fi

  from=${GANDER_FROM:-https://github.com/plumarius/gander/releases/latest/download}
  package=gander-$system-$processor.tar.gz
  app=$HOME/.local/share/gander-app
  bin=$HOME/.local/bin
  if [ -e "$bin/gander" ] || [ -L "$bin/gander" ]; then
    [ "$(readlink "$bin/gander" || true)" = "$app/gander/gander" ] || fail "$bin/gander is there, and it is not from this script. Move it first"
  fi

  mkdir -p "$app" "$bin"
  new=$(mktemp -d "$app/new.XXXXXX")
  trap 'rm -rf "$new"' EXIT
  trap 'exit 1' HUP INT TERM
  echo "Downloading $package, of about 300 MB"
  curl -fL --progress-bar -o "$new/$package" "$from/$package"
  curl -fsSL -o "$new/$package.sha256" "$from/$package.sha256"
  (cd "$new" && check "$package.sha256") || fail "$package is not the file of the release"
  tar -xzf "$new/$package" -C "$new"
  "$new/gander/gander" help >/dev/null || fail "gander does not start on this system"
  # Without input it ends at once. An old Linux does not have the glibc that it needs.
  "$new/gander/src/emulator/icicle/target/release/gander-emulator" "$new/gander/src/emulator/icicle/processors" </dev/null >/dev/null || fail "the emulator of gander does not start on this system"

  # From here to the end, a Ctrl-C must not leave the user without gander.
  trap '' HUP INT TERM
  if [ -e "$app/gander" ]; then mv "$app/gander" "$new/old"; fi
  if ! mv "$new/gander" "$app/gander"; then
    if [ -e "$new/old" ]; then mv "$new/old" "$app/gander"; fi
    fail "cannot write in $app"
  fi
  ln -sf "$app/gander/gander" "$bin/gander"
  echo "Installed $bin/gander"
  case :$PATH: in *":$bin:"*) ;; *) echo "Put $bin in your PATH to use it as: gander" ;; esac
}

check() {
  if command -v sha256sum >/dev/null; then sha256sum -c "$1" >/dev/null; else shasum -a 256 -c "$1" >/dev/null; fi
}

fail() {
  echo "$1" >&2
  exit 1
}

main
