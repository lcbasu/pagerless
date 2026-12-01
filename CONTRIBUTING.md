# Contributing to Pagerless

Thanks for helping. This page is everything you need to send a change.

## Run it locally

You need Node 22 (`.nvmrc`), pnpm 10, Docker (for Mailpit) and
[gitleaks](https://github.com/gitleaks/gitleaks) (`brew install gitleaks`).

```bash
pnpm install
make hooks   # pre-push runs make ci
make dev     # the whole stack on your machine, no cloud account needed
```

`make dev` starts every Worker under `wrangler dev`, the web app on
http://localhost:5180, a sample shop, fake host, fake Twilio and Mailpit.
Ports and packages are listed in [CLAUDE.md](CLAUDE.md#layout-and-local-ports).

## Before you open a pull request

```bash
make ci      # secret scan, lint, typecheck, tests
```

- Tests come with every change, next to the code (`*.test.ts`, Vitest).
  A bug fix comes with a test that fails before the fix.
- `packages/schema` is the single source of truth for wire types and
  interfaces. Import from `@pagerless/schema`; never redefine a type.
- No new dependency without a reason in the commit message.
- No secret in code, tests, logs or fixtures. A test value that looks like a
  key goes in `.gitleaksignore` with a line saying why it is not one.
- Words a user sees are plain: "Undo the 3:08 update", not "rollback v142".

The full code bar is in [CLAUDE.md](CLAUDE.md). Product decisions are in
[docs/DECISIONS.md](docs/DECISIONS.md); a change to one of them needs an
issue first.

## Commits

Conventional messages (`fix(core): ...`, `feat(sdk-js): ...`); the body
says why.

Every commit is signed off under the
[Developer Certificate of Origin](https://developercertificate.org/):

```bash
git commit -s
```

The `Signed-off-by:` line says you wrote the change, or have the right to
send it, under the project's license. There is no CLA.

## Pull requests

Fork, branch from `main`, open the pull request against `main` and fill in
the template. Small pull requests get reviewed first.

## License

By contributing you agree your work is licensed under the license of the
folder you change: AGPL-3.0 for the repo ([LICENSE](LICENSE)), MIT for the
SDKs under `sdk/` (each has its own `LICENSE`).

## Security

Never report a vulnerability in a public issue. See [SECURITY.md](SECURITY.md).
