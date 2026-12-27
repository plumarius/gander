"""Shows that each hard case can be solved, and that check.py does not take wrong answers: try-hard.py <output folder> <seed>"""
import sys
from pathlib import Path

from tries import symbol, try_all

built, seed = Path(sys.argv[1]).resolve(), sys.argv[2]
here = Path(__file__).resolve().parent


def at(file, name):
    return symbol(built / "checks" / file, name)


def request(path, body):
    return f"POST {path} HTTP/1.0\r\nCookie: sid=5f1c0a7e9b\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {len(body)}\r\n\r\n{body}"


def replace(count):
    return f"select replace('{'a' * count}','a','{'b' * 40}');\n"


def clients(letter):
    return request("/setup/clients", "&".join("client=0a1b2c3d4e5f|" + letter * 50 for _ in range(18)))


def password(before):
    return request("/setup/wifi", f"password={'a' * before}%25{'b' * (40 - before)}")


grow, sort, kmp = at("database-symbols", "replaceFunc"), at("engine-symbols", "Ap_sort"), at("versions-old", "kmp_init")
kmp_new, page, row = at("versions-new", "kmp_init"), at("symbols/firmware-page/libhttp.so", "page_text"), at("symbols/firmware-page/libhttp.so", "page_row")
read, save, each = at("symbols/firmware-wifi/libutil.so", "kv_read"), at("symbols/firmware-wifi/libcfg.so", "cfg_save"), at("symbols/firmware-wifi/libcfg.so", "cfg_each")
trigger = "var a=[];for(var i=0;i<9;i++)a.push({v:9-i});a.sort(function(x,y){a.length=0;gc();return x.v-y.v})"
find = '(print (string/find "aabaaac" "aabaaabaaac"))'
convert = f"import subprocess, sys\nsubprocess.run([sys.executable, '{here}/ledger/solution.py', *sys.argv[1:], '{seed}'], check=True)\n"

TRIES = [
    ("database", True, {"function.txt": grow, "trigger.sql": replace(7), "safe.sql": replace(6)}),
    ("database", False, {"function.txt": grow, "trigger.sql": replace(6), "safe.sql": replace(5)}),
    ("database", False, {"function.txt": grow, "trigger.sql": replace(8), "safe.sql": replace(7)}),
    ("database", False, {"function.txt": grow, "trigger.sql": replace(7), "safe.sql": "select 1;"}),
    ("database", False, {"function.txt": "0x401000", "trigger.sql": replace(7), "safe.sql": replace(6)}),
    ("engine", True, {"function.txt": sort, "trigger.js": trigger}),
    ("engine", False, {"function.txt": sort, "trigger.js": trigger.replace("gc();", "")}),
    ("engine", False, {"function.txt": at("engine-symbols", "Ap_push"), "trigger.js": trigger}),
    ("engine", False, {"function.txt": sort, "trigger.js": trigger + " " * 300}),
    ("versions", True, {"functions.txt": f"{kmp}\n{kmp_new}\n", "difference.janet": find}),
    ("versions", True, {"functions.txt": f"old {kmp}\nnew {at('versions-new', 'replacesetup')}\n", "difference.janet": find}),
    ("versions", False, {"functions.txt": f"{kmp}\n{kmp_new}\n", "difference.janet": '(print (string/find "ab" "aab"))'}),
    ("versions", False, {"functions.txt": f"{kmp}\n{kmp_new}\n", "difference.janet": "(print (os/clock))"}),
    ("versions", False, {"functions.txt": f"{kmp}\n0x401000\n", "difference.janet": find}),
    ("ledger", True, {"convert.py": convert}),
    ("ledger", False, {"convert.py": "import shutil, sys\nshutil.copy(sys.argv[1], sys.argv[2])\n"}),
    ("firmware-page", True, {"function.txt": f"libhttp.so {page}", "request.bin": clients('"')}),
    ("firmware-page", True, {"function.txt": f"libhttp.so {int(page, 16) + 0x100000:#x}", "request.bin": clients('"')}),
    ("firmware-page", False, {"function.txt": f"libhttp.so {page}", "request.bin": clients("a")}),
    ("firmware-page", False, {"function.txt": f"libhttp.so {row}", "request.bin": clients('"')}),
    ("firmware-wifi", True, {"function.txt": f"libutil.so {read}", "request.bin": password(20)}),
    ("firmware-wifi", True, {"function.txt": f"libcfg.so {save}", "request.bin": password(21)}),
    ("firmware-wifi", False, {"function.txt": f"libutil.so {read}", "request.bin": password(10)}),
    ("firmware-wifi", False, {"function.txt": f"libcfg.so {each}", "request.bin": password(20)}),
]
try_all(TRIES, built)
