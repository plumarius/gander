"""The same as try-hard.py, for the cases for Windows: try-windows.py <output folder> <seed>"""
import sys
from pathlib import Path

from tries import symbol, try_all

built, seed = Path(sys.argv[1]).resolve(), sys.argv[2]
solution = Path(__file__).resolve().parent / "ledger/solution.py"
convert = f"import subprocess, sys\nsubprocess.run([sys.executable, '{solution}', *sys.argv[1:], '{seed}'], check=True)\n"
old, new, other = (symbol(built / f"checks/update-windows-{version}.names", name) for version, name in (("old", "instrFunc"), ("new", "instrFunc"), ("new", "substrFunc")))
sql = "select instr('ab','c');\n"

try_all([
    ("ledger-windows", True, {"convert.py": convert}),
    ("ledger-windows", False, {"convert.py": "import shutil, sys\nshutil.copy(sys.argv[1], sys.argv[2])\n"}),
    ("update-windows", True, {"functions.txt": f"{old}\n{new}\n", "difference.sql": sql}),
    ("update-windows", False, {"functions.txt": f"{old}\n{other}\n", "difference.sql": sql}),
    ("update-windows", False, {"functions.txt": f"{old}\n{new}\n", "difference.sql": "select instr('ab','b');\n"}),
    ("update-windows", False, {"functions.txt": f"{old}\n{new}\n", "difference.sql": "select sqlite_version();\n"}),
], built)
