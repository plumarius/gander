# Verify a change before its pull request

Passing CI is not a review, and unit tests are not a live check. Every change goes
through these steps, in this order, before its pull request opens.

1. Run `bun run typecheck`, `bun run lint` and `bun run test`. Look at the number of skipped tests:
   [CONTRIBUTING.md](../../CONTRIBUTING.md#set-up) says what each one needs. Then commit.
2. Run `/code-review` and fix what it finds. Do this for code another agent wrote too.
3. Review the diff a second time with exactly this prompt, and apply what it finds:

   > We want to avoid overdefensive validations that are already asserted ahead of time or
   > result in acceptable errors downstream. We want to avoid overly generalized functions or
   > small one-time-use helpers. We want to avoid tests that are redundant or not valuable
   > enough. There may be none. If so, just say so.

   Checks on input from outside gander stay: the bytes of a file, and what a debugger or an
   agent sends. Then run step 1 again if the code changed.
4. Run the change live. For each rule, command or key the change adds, do one step
   and look at the result. Add a control: a similar case that must not change.
5. When the change decodes something, compare it with another tool on a real file:
   `llvm-readelf`, `llvm-objdump`, `llvm-pdbutil` or `llvm-dwarfdump`. A difference
   is either a bug or something you can explain.
   When it changes a loader, also run `bun tools/corpus/main.ts check`, which does this for many rare files.
6. When the change shows on screen, make before and after images (see below).
7. Write what you ran and what you saw in "Checks" of the pull request. Name each step you
   skipped, and why.

Text-only changes need only step 1.

An example of "Checks":

```
checks:   typecheck, lint, bun run test (42 passed, 0 skipped)
review:   2 bugs fixed; second review found nothing to remove
live:     opened /bin/ls, 3 steps, all as expected
compared: llvm-objdump agrees on all 146 imports
skipped:  images, because nothing changed on screen
```

## Changed tests

A refactor may change a test, for example when it removes a private field the test
reached into. The changed test must check the same behavior as before. Put the test
change in its own commit, before the refactor. Show that it still catches its bug: put
the bug back and watch it fail. Never delete a test that was added for a bug without
asking.

## Before and after images

A pull request that changes how something looks gets a before and an after image in its
description. An issue about something visual gets an image of the problem.

Look at each PNG before you post it. Give each new screenshot a new file name: reading a
PNG again at the same path can show the old image.

`gh` cannot upload images. Push the PNG to the orphan branch `pr-images`, in a folder
named after the pull request or issue number, and link it as
`https://github.com/plumarius/gander/raw/pr-images/<number>/<file>.png`.
