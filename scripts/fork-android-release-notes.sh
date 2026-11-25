#!/usr/bin/env bash
# Fork-only: prints the release notes for Android release android[-<variant>]-v<X.Y.Z> as Markdown.
# Usage: scripts/fork-android-release-notes.sh <X.Y.Z> [production|preview] [target-ref] [package]
# Needs full history and the fork's android tags; fetches upstream stable tags itself.
set -euo pipefail

version=$1
variant=${2:-production}
target=${3:-HEAD}
package=${4:-}
upstream_url=https://github.com/pingdotgg/t3code

if [[ $variant == production ]]; then prefix=android-v; else prefix=android-$variant-v; fi

# The mobile version says nothing about the upstream base, so find the nearest upstream stable tag.
fetch_upstream_stable_tags() {
  local missing
  mapfile -t missing < <(
    git ls-remote --tags --refs "$upstream_url.git" 'v*' | awk '{print $2}' |
      { grep -E '^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$' || true; } |
      while read -r ref; do git rev-parse -q --verify "$ref" >/dev/null || echo "$ref:$ref"; done
  )
  ((${#missing[@]} == 0)) || git fetch -q --no-tags "$upstream_url.git" "${missing[@]}"
}

upstream_base() {
  git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude '*-*' "$1" 2>/dev/null | sed 's/^v//' || true
}

fetch_upstream_stable_tags
base=$(upstream_base "$target")

previous=$(
  { git tag -l "${prefix}*" | sed "s/^$prefix//" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; } |
    grep -vx "$version" | { cat; echo "$version"; } | sort -V |
    grep -B1 -x "$version" | grep -vx "$version" || true
)

# Fork-internal docs and CI are not changes to the shipped build.
log_patches() {
  git log --no-merges --format='- %s (%h)' "$@" | { grep -vE '^- [a-z]+\(fork\)!?:' || true; }
}

exclude=()
[[ -z $base ]] || exclude+=("^v$base")
if [[ -n $previous ]]; then
  previous_base=$(upstream_base "$prefix$previous")
  [[ -z $previous_base ]] || exclude+=("^v$previous_base")
  # Rebased patches that did not change drop out by patch-id; upstream history is excluded.
  changes=$(log_patches --cherry-pick --right-only "$prefix$previous...$target" "${exclude[@]}")
  echo "## Changes since $previous"
else
  previous_base=""
  changes=$(log_patches "$target" "${exclude[@]}" | head -n 50)
  echo "## Fork patches"
fi
echo
echo "${changes:-No fork changes.}"
if [[ -n $base ]]; then
  echo
  echo "## Upstream"
  echo
  if [[ -n $previous_base && $previous_base != "$base" ]]; then
    echo "Rebased from upstream $previous_base onto [$base]($upstream_url/releases/tag/v$base)" \
      "([changes]($upstream_url/compare/v$previous_base...v$base))."
  else
    echo "Based on upstream [$base]($upstream_url/releases/tag/v$base)."
  fi
fi
echo
echo "## Install"
echo
echo "Open the APK link below on the phone to install${package:+ ($package)}."
