"""Prints the functions of a PDB as nm does, because a DLL of Windows does not keep their names: pdb-names.py <llvm-pdbutil> <pdb> <dll>"""
import re
import struct
import subprocess
import sys

tool, pdb, dll = sys.argv[1:]
data = open(dll, "rb").read()
header = struct.unpack_from("<I", data, 0x3C)[0]
sections, optional = struct.unpack_from("<H", data, header + 6)[0], struct.unpack_from("<H", data, header + 20)[0]
base = struct.unpack_from("<Q", data, header + 24 + 24)[0]
starts = [struct.unpack_from("<I", data, header + 24 + optional + 40 * i + 12)[0] for i in range(sections)]
said = subprocess.run([tool, "dump", "-symbols", pdb], capture_output=True, text=True, check=True).stdout
found = re.findall(r"S_[LG]PROC32 \[size = \d+\] `(.*)`\n.*addr = (\d+):(\d+)", said)
for address, name in sorted((base + starts[int(section) - 1] + int(offset), name) for name, section, offset in found):
    print(f"{address:x} t {name}")
