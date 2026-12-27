"""Gives answers to check.py, right and wrong ones, and says if it takes only the right ones."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def symbol(file, name):
    said = file.read_text() if file.suffix == ".names" else subprocess.run(["nm", file], capture_output=True, text=True).stdout
    lines = said.split("\n")
    return "0x" + next(line.split()[0] for line in lines if line.endswith(" " + name)).lstrip("0")


def try_all(tries, built):
    bad = 0
    for case, wanted, files in tries:
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                (Path(folder) / name).write_text(text)
            said = subprocess.run([sys.executable, Path(__file__).with_name("check.py"), case, folder, built], capture_output=True, text=True).stdout
        good = json.loads(said)["solved"] == wanted
        bad += not good
        print("ok " if good else "BAD", case, said.strip())
    sys.exit(bad > 0)
