#!/bin/sh
# Makes the file of the old version of the case ledger-windows, on x86-64 Linux: sh finish-windows.sh <output folder of build-windows.sh>
set -eu
rm -f "$1/ledger-windows/book.old"
"$1/checks/ledger-windows-old" import "$1/ledger-windows/book.old" < "$1/checks/ledger-windows.lines"
