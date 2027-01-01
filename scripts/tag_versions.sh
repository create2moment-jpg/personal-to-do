#!/usr/bin/env bash
# Adds the missing version tags: each commit from 0.2.0 on that raised the version in packages/ppos/__init__.py
# gets v<version>. Only adds tags, never moves or deletes one. Run by .github/workflows/tag.yml.
set -euo pipefail
file=packages/ppos/__init__.py
first=10bddd49 # the commit of 0.2.0
new=()
commits="$(git log --reverse --format=%H "$first^..HEAD" -- "$file")" # on its own line, so that an error stops the script
for commit in $commits; do
  version="$(git show "$commit:$file" | sed -nE 's/^__version__ = "([0-9]+\.[0-9]+\.[0-9]+)"$/\1/p')"
  [ -n "$version" ] || continue
  git rev-parse -q --verify "refs/tags/v$version" >/dev/null && continue
  git tag -a "v$version" "$commit" -m "Version $version"
  echo "v$version -> ${commit:0:8}"
  new+=("refs/tags/v$version")
done
if [ "${#new[@]}" -eq 0 ]; then
  echo "every version has its tag"
else
  git push origin "${new[@]}"
fi
