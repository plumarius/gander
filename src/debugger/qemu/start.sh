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
trap 'rm -rf "$folder"' EXIT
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
answers='' met='' talks='' number=0
while read -r kind how port files; do
  [ -n "$kind" ] || continue
  number=$((number + 1))
  met="$met $folder/met$number"
  if [ "$kind" = serve ]; then
    # shellcheck disable=SC2086 # one word for each file, and their names have no spaces
    gander-talk serve "$how" "$port" "$folder/met$number" - - $files </dev/null >/dev/null || exit 1
  else
    answers="$answers $folder/answer$number"
    # shellcheck disable=SC2086
    gander-talk send "$how" "$port" "$folder/met$number" "$folder/answer$number" "$folder/stopped" $files </dev/null >"$folder/heard$number" &
    talks="$talks $!"
  fi
done <<END
$peers
END
# The program always gets the same random numbers, so two runs are the same. The shell would make it ignore signals.
set -- -L "$libraries" -seed 1 -0 "$name" -g "$folder/gdb" "$@"
[ -z "$answers" ] || export GANDER_ANSWERS="$answers"
[ -z "$met" ] || export GANDER_MET="$met"
[ -z "$talks" ] || export GANDER_TALKS="$talks"
exec gander-relay "$folder" env --default-signal qemu-x86_64 -U GANDER_PROCESSES -U GANDER_RECORD "$@" 5<"$input"
