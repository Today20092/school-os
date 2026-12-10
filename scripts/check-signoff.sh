#!/usr/bin/env bash
# Fails if a commit in the range has no Signed-off-by trailer (DCO, see CONTRIBUTING.md).
# Usage: scripts/check-signoff.sh <base> <head>
# Merge commits are skipped: GitHub's "Update branch" makes them without a sign-off.
set -euo pipefail

base=$1
head=$2
missing=()
for sha in $(git rev-list --no-merges "$base..$head"); do
  if ! git show -s --format=%B "$sha" | git interpret-trailers --parse | grep -q '^Signed-off-by: '; then
    missing+=("$sha")
  fi
done

if [ ${#missing[@]} -gt 0 ]; then
  echo "These commits have no Signed-off-by line:"
  for sha in "${missing[@]}"; do git log -1 --format='  %h %s' "$sha"; done
  echo
  echo "Sign them off and force-push:"
  echo "  last commit only:  git commit --amend -s --no-edit"
  echo "  every commit:      git rebase --signoff origin/main"
  exit 1
fi
echo "Every commit in $base..$head is signed off."
