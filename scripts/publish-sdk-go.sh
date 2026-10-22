#!/usr/bin/env bash
# Publishes sdk/go to the public repo github.com/lcbasu/pagerless-go as a clean snapshot:
# one commit per release, no history from this private repo (its commit messages are internal).
# The framework adapters (gin, echo, grpc, temporal…) are nested modules so the core stays standard
# library only; each is tagged <dir>/<version> next to the core's <version>.
# Usage: scripts/publish-sdk-go.sh v0.2.0
set -euo pipefail
VERSION="${1:?usage: publish-sdk-go.sh vX.Y.Z}"
REPO="lcbasu/pagerless-go"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo "VERSION must look like v0.1.0" >&2; exit 1; }
[[ -z "$(git -C "$ROOT" status --porcelain -- sdk/go)" ]] || { echo "sdk/go has uncommitted changes" >&2; exit 1; }
grep -q "^module github.com/$REPO\$" "$ROOT/sdk/go/go.mod" || { echo "sdk/go/go.mod module must be github.com/$REPO" >&2; exit 1; }

# Nested modules: every directory under sdk/go with its own go.mod.
MODS=()
while IFS= read -r m; do MODS+=("$m"); done < <(cd "$ROOT/sdk/go" && find . -mindepth 2 -name go.mod -not -path '*/testdata/*' | sed 's|^\./||; s|/go.mod$||' | sort)
for m in "${MODS[@]}"; do
  grep -Eq "^[[:space:]]*(require[[:space:]]+)?github.com/$REPO $VERSION\$" "$ROOT/sdk/go/$m/go.mod" \
    || { echo "sdk/go/$m/go.mod must require github.com/$REPO $VERSION" >&2; exit 1; }
done

(cd "$ROOT/sdk/go" && go vet ./... && go test ./...)
for m in "${MODS[@]}"; do (cd "$ROOT/sdk/go/$m" && go vet ./... && go test ./...); done
node "$ROOT/sdk/js/scripts/leak-check.mjs" "$ROOT/sdk/go"

gh repo view "$REPO" >/dev/null 2>&1 || gh repo create "$REPO" --public --description "Pagerless Go SDK" --homepage https://pagerless.dev
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
git clone -q "https://github.com/$REPO.git" "$WORK/repo" 2>/dev/null || git -C "$WORK" init -q repo
cd "$WORK/repo"
git ls-remote --tags origin "refs/tags/$VERSION" 2>/dev/null | grep -q . && { echo "$VERSION already published" >&2; exit 1; }
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
(cd "$ROOT/sdk/go" && git ls-files -z) | (cd "$ROOT/sdk/go" && xargs -0 tar cf -) | tar xf -
git add -A
git -c user.name="Pagerless" -c user.email="sdk@pagerless.dev" commit -q -m "Go SDK $VERSION"
git branch -M main
git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
TAGS=("$VERSION")
git tag -a "$VERSION" -m "Go SDK $VERSION"
for m in "${MODS[@]}"; do
  git tag -a "$m/$VERSION" -m "Go SDK $m $VERSION"
  TAGS+=("$m/$VERSION")
done
git push -q origin main "${TAGS[@]}"
echo "Published github.com/$REPO@$VERSION and ${#MODS[@]} adapters: ${MODS[*]}"
