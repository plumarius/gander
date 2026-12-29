#!/usr/bin/env python3
"""The latency of the debugger, the speed of the processor, the first start of a new copy, real memory and the size of the download. usage: extra.py"""
import os, shutil, statistics, struct, subprocess, sys, tempfile, time
HERE = os.path.dirname(os.path.abspath(__file__))
sys.argv = ["measure.py", "0"]
code = open(f"{HERE}/measure.py").read()
# The functions of measure.py, without what it does.
exec(code.split('print("load"')[0] + "def machines()" + code.split("def machines()")[1].split("for memory in")[0])

def talk(made, text):
    packet = b"$" + text + b"#%02x" % (sum(text) & 255)
    made.stdin.write(b"d" + struct.pack("<II", 0, len(packet)) + packet); made.stdin.flush()
    answer = b""
    while not (b"#" in answer and len(answer.split(b"#", 1)[1]) >= 2):
        kind, _, size = struct.unpack("<cII", made.stdout.read(9)); data = made.stdout.read(size)
        if kind == b"d": answer += data
    made.stdin.write(b"d" + struct.pack("<II", 0, 1) + b"+")
    return answer
for turn in range(3):
    for name, program in (("docker", DOCKER), ("vm", VM)):
        _, made, _ = start(program); made.stdout.read(8) # the rest of `o`
        made.stdout.read(1)
        times = []
        for _ in range(2000): began = time.perf_counter(); answer = talk(made, b"g"); times.append((time.perf_counter() - began) * 1e6)
        print(f"{name}: read all registers, median {statistics.median(times):.0f} us, 99% {sorted(times)[1980]:.0f} us, {len(answer)} bytes"); made.stdin.close(); made.wait()

SH = f"{HERE}/out/unpacked/usr/x86_64-linux-gnu/bin/sh"
def shell(program, script):
    env = {**os.environ, "PATH": f"{os.path.dirname(program)}:{os.environ['PATH']}"}
    return subprocess.Popen(["bun", f"{ROOT}/src/app/main.ts", "run", SH, "--seconds", "50", "--", "-c", script], env=env, stdout=subprocess.PIPE, text=True)
for turn in range(3):
    for name, program in (("docker", DOCKER), ("vm", VM)):
        began = time.perf_counter(); answer = shell(program, "i=0; while [ $i -lt 1000000 ]; do i=$((i+1)); done; echo $i").communicate()[0]
        print(f"{name}: a million turns of a loop in sh: {time.perf_counter() - began:.2f} s, right: {'1000000' in answer}")

before = machines(); one = shell(VM, "dd if=/dev/zero of=/tmp/x bs=1M count=300; sleep 3"); time.sleep(2)
print("the program wrote 300 MB in /tmp: machine", *[footprint(pid) for pid in machines() - before]); one.wait()
for _ in range(3):
    copy = tempfile.mkdtemp(dir=f"{HERE}/out")
    for name in ("docker", "Image", "disk.squashfs"): open(f"{copy}/{name}", "wb").write(open(f"{HERE}/out/bin/{name}", "rb").read())
    os.chmod(f"{copy}/docker", 0o755)
    print("a new copy: first start", *(f"{once(f'{copy}/docker')[0]:.0f} ms" for _ in range(3))); shutil.rmtree(copy)
