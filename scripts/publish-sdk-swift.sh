#!/usr/bin/env bash
# Publishes sdk/swift to the public repo github.com/lcbasu/pagerless-swift as a clean snapshot:
# one commit per release, no history from this private repo (its commit messages are internal).
# Swift Package Manager resolves versions from git tags, so the tag is the release ("0.1.0", no "v").
# Usage: scripts/publish-sdk-swift.sh 0.1.0
set -euo pipefail
VERSION="${1:?usage: publish-sdk-swift.sh X.Y.Z}"
REPO="lcbasu/pagerless-swift"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo "VERSION must look like 0.1.0" >&2; exit 1; }
[[ -z "$(git -C "$ROOT" status --porcelain -- sdk/swift)" ]] || { echo "sdk/swift has uncommitted changes" >&2; exit 1; }
grep -rq "\"$VERSION\"" "$ROOT/sdk/swift/Sources" || { echo "sdk/swift/Sources has no version constant \"$VERSION\"; bump it first" >&2; exit 1; }

(cd "$ROOT/sdk/swift" && swift build && swift test)
# Check exactly what ships: the tracked files, not .build/.
SNAP="$(mktemp -d)"; WORK="$(mktemp -d)"; trap 'rm -rf "$SNAP" "$WORK"' EXIT
(cd "$ROOT/sdk/swift" && git ls-files -z | xargs -0 tar cf -) | (cd "$SNAP" && tar xf -)
node "$ROOT/sdk/js/scripts/leak-check.mjs" "$SNAP"

gh repo view "$REPO" >/dev/null 2>&1 || gh repo create "$REPO" --public --description "Pagerless Swift SDK" --homepage https://pagerless.dev
git clone -q "https://github.com/$REPO.git" "$WORK/repo" 2>/dev/null || git -C "$WORK" init -q repo
cd "$WORK/repo"
git ls-remote --tags origin "refs/tags/$VERSION" 2>/dev/null | grep -q . && { echo "$VERSION already published" >&2; exit 1; }
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
(cd "$SNAP" && tar cf - .) | tar xf -
git add -A
git -c user.name="Pagerless" -c user.email="sdk@pagerless.dev" commit -q -m "Swift SDK $VERSION"
git branch -M main
git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
git tag -a "$VERSION" -m "Swift SDK $VERSION"
git push -q origin main "$VERSION"
echo "Published github.com/$REPO@$VERSION (Xcode: File → Add Package Dependencies → https://github.com/$REPO)"
