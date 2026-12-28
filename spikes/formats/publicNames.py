# PROTOTYPE. python3 -I publicNames.py <llvm-pdbutil> <pdb> <pe>: the address and the name of each function in a PDB.
import re, struct, subprocess, sys
tool, pdb, pe = sys.argv[1:]
d = open(pe, 'rb').read(); o = struct.unpack_from('<I', d, 0x3c)[0]
n, opt = struct.unpack_from('<H', d, o + 6)[0], struct.unpack_from('<H', d, o + 20)[0]
base = struct.unpack_from('<Q', d, o + 24 + 24)[0]
rva = [struct.unpack_from('<I', d, o + 24 + opt + i * 40 + 12)[0] for i in range(n)]
text = subprocess.run([tool, 'dump', '-publics', pdb], capture_output=True, text=True).stdout
for name, s, a in re.findall(r'S_PUB32 \[size = \d+\] `(.*)`\n\s+flags = function, addr = (\d+):(\d+)', text): print(hex(base + rva[int(s) - 1] + int(a)), name)
