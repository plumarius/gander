#!/usr/bin/env python3
"""Looks at the shared folders, the end of the machine, and many at the same time, with Docker and with the machine. usage: shares.py"""
import glob, hashlib, os, shutil, signal, subprocess, tempfile, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SHELL = f"{HERE}/out/unpacked/usr/x86_64-linux-gnu/bin/sh" # one for x86-64, which QEMU runs
VM, DOCKER = f"{HERE}/out/bin/docker", shutil.which("docker")
folder = os.path.realpath(tempfile.mkdtemp(prefix="shares ñ, \"x\"-", dir=f"{HERE}/out"))
shutil.copy(SHELL, f"{folder}/sh")

def gander(program, script, *more, **how):
    env = {**os.environ, "PATH": f"{os.path.dirname(program)}:{os.environ['PATH']}"}
    words = ["bun", f"{ROOT}/src/app/main.ts", "run", "./sh", *more, "--seconds", "50", "--", "-c", script]
    return subprocess.Popen(words, cwd=folder, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **how)
def said(*all): return gander(*all).communicate()[0]

big = os.urandom(1 << 20) * 200
open(f"{folder}/big", "wb").write(big)
open(f"{folder}/ñandú, \"a\".txt", "w").write("accents\n")
open(f"{folder}/private", "w").write("only mine\n"); os.chmod(f"{folder}/private", 0o600)
open(f"{folder}/closed", "w").write("nobody\n"); os.chmod(f"{folder}/closed", 0)
os.mkdir(f"{folder}/inside"); open(f"{folder}/inside/a", "w").write("deep\n")
os.symlink("inside/a", f"{folder}/link"); os.symlink("/etc/master.passwd", f"{folder}/out"); os.symlink(f"{ROOT}/README.md", f"{folder}/up")
for i in range(3000): open(f"{folder}/inside/f{i}", "w").close()
SCRIPT = """cat ñand* private link; cat closed out up; ls inside | wc -l; echo no >new; echo no >>private; rm link; cat Private; stat -c '%u %g %a %s' private big; ls /Users/goose | wc -l; id"""
answers = {name: said(program, SCRIPT) for name, program in (("docker", DOCKER), ("vm", VM))}
print("--- docker\n" + answers["docker"] + "--- vm\n" + (("the same\n") if answers["docker"] == answers["vm"] else answers["vm"]))
for name, program in (("docker", DOCKER), ("vm", VM)):
    began = time.perf_counter(); answer = said(program, "sha256sum big")
    print(f"{name}: 200 MB of the folder, right: {hashlib.sha256(big).hexdigest() in answer}, {time.perf_counter() - began:.2f} s")
    stale = 0
    for i in range(10): # a file that changed a moment ago
        open(f"{folder}/changes", "w").write("x" * (i * 7919 + 1))
        stale += f"\n  {i * 7919 + 1}" not in said(program, "cat changes | wc -c").replace("output        ", "output\n  ")
    print(f"{name}: old contents after a change: {stale} of 10")
    making = gander(program, "cat live; sleep 1; cat live"); open(f"{folder}/live", "w").write("before\n"); time.sleep(.9); open(f"{folder}/live", "w").write("after, and longer\n")
    print(f"{name}: a change while it runs:", " | ".join(making.communicate()[0].split("\n")[1:4]))

def machines(): return set(subprocess.run(["pgrep", "-f", "com.apple.Virtualization.VirtualMachine"], capture_output=True, text=True).stdout.split())
before = machines()
one = gander(VM, "sleep 40", start_new_session=True); time.sleep(1.5); during = machines() - before
command = subprocess.run(["pgrep", "-f", f"{VM} run"], capture_output=True, text=True).stdout.split()
print("the command of the machine:", len(command), "machines:", len(during))
for each in command: os.kill(int(each), signal.SIGKILL)
time.sleep(.5); print("machines left after SIGKILL of the command:", len((machines() - before))); one.wait()
one = gander(VM, "sleep 40", start_new_session=True); time.sleep(1.5); one.kill(); time.sleep(5); print("machines left after SIGKILL of gander:", len((machines() - before)))
began = time.perf_counter(); many = [gander(VM, f"echo n{i}") for i in range(12)]; good = sum(f"n{i}" in each.communicate()[0] for i, each in enumerate(many))
print(f"12 machines at the same time: {good} right, {time.perf_counter() - began:.2f} s")
os.chmod(f"{folder}/closed", 0o600); shutil.rmtree(folder)
