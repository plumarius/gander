#!/bin/sh
# Writes to /about what the licenses of these packages of Debian ask for: `doc` has their texts, and `sources` the exact source of each one,
# with those that it was built from, as `name=version`.
set -eu
mkdir -p /about/doc
for package in "$@"; do
  mkdir -p "/about/doc/$package"
  cp -L "/usr/share/doc/$package/copyright" "/about/doc/$package/"
done
{
  dpkg-query -W -f '${source:Package}=${source:Version}\n' "$@"
  dpkg-query -W -f '${Built-Using}, ${Static-Built-Using}\n' "$@" | tr ',' '\n' | sed -n 's/^ *\([^ ]*\) (= \([^)]*\)).*/\1=\2/p'
} | sort -u >/about/sources
