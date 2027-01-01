# Our own fuzzer for one function

`gander fuzz` runs one function of a binary with many inputs. The loop is in our Rust program (`src/emulator/icicle/src/fuzz`), next to the emulator:

```
restore the start -> write the input -> run -> which code ran? -> keep it, or a place where it stopped
```

- **The loop is in Rust, and TypeScript only starts it, shares what the emulators find and explains the results.** With the loop in TypeScript, each run
  was some messages, and there were 150 runs each second. Now there are 23,000 in one emulator, for a parser of JSON.
- **There are no options for the techniques.** The user knows the function, and not which mutation is good. gander does what the papers found to help:
  the counts of AFL to know what is new; from Redqueen, to write the other side of a comparison where the input had the first one, after it changed all the bytes that do
  not matter; one byte at a time only in the bytes that matter; and inputs that do not end are not kept.
- **It makes long inputs.** A part of the input many times, such as `%20%20%20...`, is what goes over the end of a buffer. Each new entry gets it once in each place that matters, and it also
  happens at random. Without this, 20 runs of 30 seconds never found CVE-2014-2525 of libyaml. radamsa and AFL++ do it too.
- **Long inputs are slow, so they get less.** What each new entry gets once has a third of the work, and not of the runs. Of two entries, the faster one is changed, as AFL prefers fast ones too.
  With long inputs and without this, the fuzzer got to 3% less code than before in texts. With it, to 4% more in 13 formats.
- **A number in a text changes as a whole**, because `size=12` needs five right bytes to be `size=65535`. libFuzzer and radamsa do it too.
- **A comparison can use the input after a sum or a xor**, such as `(x ^ key) == 7`. gander finds the place that changes in the same way from one run to the other. AFL++ does it too.
- **gander looks for the comparison before `ja`, `jbe` and `jle` itself.** Icicle sees a branch that looks at one flag, and these look at two. Compilers use them for each small range, such as
  `x - 'a' < 26`, and without this, the fuzzer never found a bug behind a range of a number of 32 bits. In 12 formats, it gets to as much code as before. A bit mask, `test` and then `je`, is still not seen.
- **Half of the runs look at what is known, and half try something new.** Without this rule, each emulator only looked at the inputs of the others, and 4 of 20 runs never found the bug of libheif.
- **New code in the libraries of the program counts too**, because a function often only gives the input to a library. The libc and the other libraries of the system do not count: gander has its own.
- **Many emulators with other random numbers**, half of the processors and 8 at most, and each one gets what the others find.
- **The answer says "places" and not "bugs"**, because a stop is where a bug shows, and the paper "Evaluating Fuzz Testing" shows how wrong other counts are. It always says how much code ran, because
  "nothing found" means nothing without it.
- **Each place runs again in `emulate` before the answer**, with the same words and the same command for the user. So the fuzzer cannot say something that `emulate` does not.
- **Nothing is invented.** An import that is not here stops the function, and it is `unfinished`, not a bug. Tools that make up memory for a missing pointer (UC-KLEE, MicroX) can run
  more code, and also tell about stops that no caller can cause.
- **An input can run 20 times as many instructions as the slowest seed, at least a million, and at most a hundred million.** Bytes that `memcpy` moves count too: without this, an image of
  200 MB took most of the time.
- **What it finds goes to a folder with the name of the function**, so the next run goes on, and says if an old crash still happens.

## Considered options

- **AFL++ with its QEMU mode, or Icicle's own fuzzer**: they run a whole program that reads a file, so somebody has to write a program that calls the function. They are the right tool for that, and
  need Linux or a build of the target.
- **LibAFL**: a good library for the loop, but most of it is for many kinds of targets, and our loop has 800 lines.

## How well it works

20 runs of at most 60 seconds each, three times for stb, with 5 emulators on a Mac with 10 processors:

| function | bug | found | median | slowest |
| --- | --- | --- | --- | --- |
| `cJSON_ParseWithLength`, cJSON 1.7.15 | reads one byte after the input | 20 of 20 | 0.7 s | 0.8 s |
| `stbi_load_gif_from_memory`, stb of Debian | CVE-2023-45661, reads before a block | 60 of 60 | 1.2 s to 2.3 s | 11.7 s |
| decode an image, libheif 1.21.2 | CVE-2026-32741, writes after a block | 20 of 20 | 3.6 s | 9.5 s |

Each one had one small good file to start from. One run of a minute on cJSON 1.7.18 and one on libheif 1.22.0, which have the fixes, found nothing.

When a small library calls the function, and the bug is in the other library, 20 runs of each, with 10 emulators at the same time:

| bug | median, only the code of the file counts | median, the libraries count too |
| --- | --- | --- |
| CVE-2023-45661 | 3.0 s | 1.6 s |
| CVE-2026-32741 | 7.3 s | 4.0 s |

All the runs found the bug. The comparisons already look at all the code, so it was also found before, with luck and many more runs. In libpng, where a checksum ends each part of the file, both
ways get to about as many blocks in 9 seconds, and the new one has half as many runs, because its inputs get further.

Two bugs need a long input. 20 runs of at most 30 seconds each, with 2 emulators:

| bug | found before the long inputs | found now | median now |
| --- | --- | --- | --- |
| CVE-2014-2525, libyaml 0.1.5 | 0 of 20 | 20 of 20 | 1.5 s |
| CVE-2015-8863, jq 1.5 | 15 of 20 | 20 of 20 | 5.5 s |

CVE-2023-50246 of jq 1.7 is still hard: 1 of 20 in 20 seconds, before and now. The bugs of the first table take about the same time as before.

These ideas were measured too, and got to no more code in 8 formats: to prefer inputs that run rare code (Entropic), to make the inputs shorter, one change at a time, to count how near a comparison is,
the trees and lines of radamsa, to repair sizes (FrameShift), and to keep the largest counts (IJON).

A run without a result ends after its time. Measure again after a change of the loop, with 20 runs, because one run says little.
