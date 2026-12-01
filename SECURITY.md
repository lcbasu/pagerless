# Security

Pagerless wakes people up when something breaks, and it holds keys that can
act on their apps. We take reports seriously.

## Report a vulnerability

Use GitHub's private reporting:
**Security → Report a vulnerability** on this repository.

Please do not open a public issue, pull request or discussion for it.

Include what you found, how to reproduce it, and what an attacker could do
with it. We aim to answer within a week and to keep you updated until it is
fixed. We credit reporters in the fix unless you ask us not to.

## What is in scope

- The hosted service at pagerless.dev and its subdomains
- Everything in this repository: the cloud Workers, web and iOS apps, and
  the SDKs (`pagerless` on npm, the Go, Python, Dart, Swift and Android SDKs)

Fixes land on `main` and in the latest release of each SDK.

## Please do not

- Access, change or delete data that is not yours
- Send alerts, calls or messages to people who did not agree to it
- Run denial-of-service or load tests against the hosted service
- Use social engineering or physical attacks

Testing within these rules, in good faith, is welcome, and we will not take
action against you for it.
