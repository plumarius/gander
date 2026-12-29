#!/usr/bin/env python3
"""Compares the virtual machine with Docker on this Mac, one run of each in turns. usage: measure.py [runs]
start: from the start of the command until the debugger hears from QEMU. run: all of `gander run isolated`, from the shell to the end.
base: `gander --help`, what gander takes without any program."""
import os, re, shutil, socket, statistics, subprocess, sys, threading, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
FOLDER = f"{ROOT}/tests/fixtures/debugger"
RUNS = int(sys.argv[1]) if len(sys.argv) > 1 else 20
IMAGE = subprocess.check_output(["bun", f"{ROOT}/tools/qemu/imageName.ts"], text=True).strip()
VM, DOCKER = f"{HERE}/out/bin/docker", shutil.which("docker")
server = socket.create_server(("0.0.0.0", 0), backlog=99)
PORT = str(server.getsockname()[1])

def words(program):
    return [program, "run", "--rm", "-i", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=512", "--user=501:20",
            "--tmpfs=/tmp:exec", "--sysctl=net.ipv4.ip_unprivileged_port_start=0", f"--mount=type=bind,source={FOLDER},target={FOLDER},readonly",
            f"--workdir={FOLDER}", IMAGE, "/usr/x86_64-linux-gnu", "/dev/null", "", f"{FOLDER}/isolated", f"{FOLDER}/isolated", "0", PORT]

def start(program, env={}):
    began = time.perf_counter()
    made = subprocess.Popen(words(program), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**os.environ, **env})
    first = made.stdout.read(1)
    took = time.perf_counter() - began
    return took * 1000, made, first == b"o"

def once(program, env={}):
    took, made, good = start(program, env)
    made.stdin.close(); made.stdout.read(); made.wait()
    return took, good

def run(program):
    env = {**os.environ, "PATH": f"{os.path.dirname(program)}:{os.environ['PATH']}", "GANDER_SECRET": "x"}
    began = time.perf_counter()
    done = subprocess.run(["bun", f"{ROOT}/src/app/main.ts", "run", f"{FOLDER}/isolated", "--", PORT], env=env, capture_output=True, text=True)
    return (time.perf_counter() - began) * 1000, done.stdout

def say(name, all):
    all = sorted(all)
    print(f"{name:34} median {statistics.median(all):6.0f} ms   from {all[0]:5.0f} to {all[-1]:5.0f}   n={len(all)}", flush=True)

print("load", os.getloadavg())
starts, runs, base, outputs, bad = {VM: [], DOCKER: []}, {VM: [], DOCKER: []}, [], set(), 0
for i in range(RUNS):
    for program in ([VM, DOCKER] if i % 2 else [DOCKER, VM]):
        took, good = once(program); starts[program].append(took); bad += not good
        took, output = run(program); runs[program].append(took); outputs.add(output)
    began = time.perf_counter(); subprocess.run(["bun", f"{ROOT}/src/app/main.ts", "--help"], capture_output=True); base.append((time.perf_counter() - began) * 1000)
for name, program in (("docker", DOCKER), ("vm", VM)):
    say(f"start, {name}", starts[program]); say(f"run, {name}", runs[program])
say("base, gander --help", base)
print("different outputs in all runs:", len(outputs), "  starts without QEMU:", bad)
print(*outputs)
for cpus, memory in ((1, 1024), (2, 1024), (4, 256), (4, 512), (4, 4096), (8, 1024)):
    say(f"start, vm {cpus} processors, {memory} MB", [once(VM, {"VM_CPUS": str(cpus), "VM_MEMORY": str(memory)})[0] for _ in range(7)])
def machines(): return set(subprocess.run(["pgrep", "-f", "com.apple.Virtualization.VirtualMachine"], capture_output=True, text=True).stdout.split())
def footprint(pid):
    found = re.search(r"Footprint: ([\d.]+ \w+)", subprocess.run(["footprint", "-p", pid], capture_output=True, text=True).stdout)
    return found[1] if found else "?"
for memory in (256, 512, 1024, 4096):
    before = machines(); _, made, _ = start(VM, {"VM_MEMORY": str(memory)}); time.sleep(.5)
    print(f"memory, vm of {memory} MB with the program stopped:", *[f"machine {footprint(pid)}" for pid in machines() - before], f"command {footprint(str(made.pid))}")
    made.stdin.close(); made.wait()
