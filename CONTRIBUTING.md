# Contributing to gander

Thanks for helping. This page explains how to report a problem, how to set up
the code, and what a pull request needs before it can merge.

Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md). In
short: be excellent to each other.

## Report a bug or ask for a feature

Open an issue on [GitHub Issues](https://github.com/plumarius/gander/issues).
For a security problem, do not open a public issue. Report it privately, as
[SECURITY.md](SECURITY.md) explains.

Before you start on a large change, open an issue first, so we can agree on the
design before you write the code.

## Set up

gander runs on [Bun](https://bun.sh). The emulator is a small program in Rust,
so it also needs [Rust](https://rustup.rs).

```sh
git clone https://github.com/plumarius/gander.git
cd gander
bun install
bun run build       # the emulator
git config core.hooksPath scripts/hooks
```

The last line turns on the pre-push hook. It runs the typecheck, the lint and the
tests before every push.

```sh
bun run start ./a.out
bun run typecheck
bun run lint
bun run test
```

Some tests need more than Bun. Without it they are skipped, and the summary
counts them as `skip`:

| Tests | What they need |
|---|---|
| The emulator and the fuzzer | `bun run build` |
| Types written in C | [zig](https://ziglang.org) 0.13 or newer in the `PATH` |
| Programs in QEMU | Docker, and the image that `bun run start run ./a.out` builds the first time. Or [without Docker](README.md#run-without-docker), on Linux and on a Mac with Apple silicon |

`bun run lint` finds likely mistakes with [Biome](https://biomejs.dev). It does not
format the code. [biome.jsonc](biome.jsonc) has the rules that are off, with the reasons.

CI runs all of them. [Verify a change](docs/agents/verify-a-change.md) says when
to also compare gander with the corpus, a set of rare files.

[GLOSSARY.md](GLOSSARY.md) explains the words the code uses.
[Facts and types](docs/engineering/facts-and-types.md) and
[Files and folders](docs/engineering/files-and-folders.md) have the rules that a
review checks, and [docs/adr/](docs/adr/) records the larger design decisions.

## Pull requests

Make one pull request per user-visible change, on its own branch. Commits on
the branch can say anything. The pull request is squash merged into one commit
on main, and its title becomes that commit's subject.

The title follows [Conventional Commits](https://www.conventionalcommits.org).
For `feat`, `fix` and `perf`, it also becomes one line in CHANGELOG.md, so write
it for people who use gander, in the imperative, lowercase after the colon:

```
feat: show who calls a function
fix: say why a debug server ended, also on Linux
```

[AGENTS.md](AGENTS.md) has the full rules: the types, breaking changes, and how
to list several changelog lines when one pull request holds more than one
change.

A pull request merges only after the `Typecheck and build` and
`Check commit messages` checks pass. Add tests for the change: a fix gets a
test that fails without it.

Do not copy code from projects with a GPL or LGPL license, such as Rizin. Ideas
are fine.

## Releasing

[release-please](https://github.com/googleapis/release-please) keeps a pull
request open, such as "chore(main): release 0.2.0", that sets the next version
in `package.json` and adds its section to `CHANGELOG.md`. It writes both from
the commit messages. To release, merge that pull request. A release has no
binaries yet: gander runs from its source.

## License

By contributing, you agree that your contribution is licensed under the
[MIT License](LICENSE).
