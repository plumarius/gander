#!/bin/sh
# start.sh <libraries> <input> <peers> <name> <program> <count> [variables] [arguments]: runs a program in QEMU.
#   <peers>: who talks with the program through the network, one in each line, such as `serve any 80 file` or `send udp 69 file1 file2`. talk.c does it.
#   <name>: what the program sees as its own name.
#   <count>: how many variables such as A=1 its environment gets.
# stdin and stdout are the connection for the debugger, and what the program writes goes to stderr.
# SIGINT stops the program, which stays under the debugger.
libraries=$1 input=$2 peers=$3 name=$4 program=$5 count=$6
shift 6
folder=$(mktemp -d)
chmod 711 "$folder" # a program of root can change its user, and the programs that it starts still have to find what GANDER_RECORD names
trap 'kill -KILL $screen 2>/dev/null; rm -rf "$folder"' EXIT
# Waits until $1 is there, while the process $2 lives.
wait_for() {
  while [ ! -e "$1" ]; do
    kill -0 "$2" 2>/dev/null || exit 1
    sleep 0.01
  done
}
run=$program
if [ ! -x "$program" ]; then # a file that came from the network often has no permission to run
  run=$folder/program
  cp "$program" "$run" && chmod +x "$run" || exit 1
fi
# The words of QEMU: `-E A=1` for each variable, the program, and its arguments. Each word goes from the start to the end.
left=$#
while [ "$count" -gt 0 ]; do
  set -- "$@" -E "$1"
  shift
  count=$((count - 1)) left=$((left - 1))
done
set -- "$@" "$run"
while [ $left -gt 0 ]; do
  set -- "$@" "$1"
  shift
  left=$((left - 1))
done
exec 3<&0 # a command in the background gets no input, unless it says so
relay=$(command -v gander-relay)
answers='' met='' number=0
while read -r kind how port files; do # only in the container
  [ -n "$kind" ] || continue
  number=$((number + 1))
  met="$met $folder/met$number"
  if [ "$kind" = serve ]; then
    # shellcheck disable=SC2086 # one word for each file, and their names have no spaces
    gander-talk serve "$how" "$port" "$folder/met$number" - - $files </dev/null >/dev/null 3<&- || exit 1
  else
    answers="$answers $folder/answer$number"
    # shellcheck disable=SC2086
    gander-talk send "$how" "$port" "$folder/met$number" "$folder/answer$number" "$folder/stopped" $files </dev/null >"$folder/heard$number" 3<&- &
  fi
done <<END
$peers
END
# The program always gets the same random numbers, so two runs are the same. The shell would make it ignore signals.
set -- -L "$libraries" -seed 1 -0 "$name" -g "$folder/gdb" "$@"
[ -z "$answers" ] || export GANDER_ANSWERS="$answers"
[ -z "$met" ] || export GANDER_MET="$met"
if [ -n "$relay" ]; then # our own QEMU, where each process that the program makes has a connection too
  exec gander-relay "$folder" env --default-signal qemu-x86_64 -U GANDER_PROCESSES -U GANDER_RECORD "$@" 5<"$input" 3<&-
fi
# With a terminal, a program writes each line at once. With a pipe it keeps them, and a crash loses them.
socat -u "PTY,link=$folder/screen,raw,echo=0,wait-slave,pty-interval=0.01" STDERR 3<&- &
screen=$!
wait_for "$folder/screen" $screen
exec 4>"$folder/screen" # the screen ends when nobody has it open
env --default-signal qemu-x86_64 "$@" <"$input" >&4 2>&1 3<&- 4>&- &
qemu=$!
# QEMU only looks at the connection while the program does not run. It always takes this signal itself.
trap 'kill -TRAP $qemu' INT
wait_for "$folder/gdb" $qemu
socat - "UNIX:$folder/gdb" <&3 4>&- &
connection=$!
while kill -0 $connection 2>/dev/null; do wait $connection; done # a signal ends one wait
kill -KILL $qemu 2>/dev/null
wait $qemu 2>/dev/null
# shellcheck disable=SC2016 # a packet of GDB, not a variable
[ $? = 137 ] && printf '$X09#c1' 2>/dev/null # SIGKILL also ends QEMU, which cannot tell the debugger
exec 4>&-
wait $screen 2>/dev/null
