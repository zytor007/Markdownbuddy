#!/bin/sh
# Emit a Pages tree from committed files without touching the checkout or staging area.
set -eu
cd "$(git rev-parse --show-toplevel)"
scratch=$(mktemp -d)
trap 'rm -f "$scratch/index" "$scratch/index.lock"; rmdir "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
git read-tree --empty

add_file() {
    blob=$(git rev-parse --verify "HEAD:docs/$1")
    git update-index --add --cacheinfo "100644,$blob,$2"
}

empty=$(git hash-object -w --stdin </dev/null)
git update-index --add --cacheinfo "100644,$empty,.nojekyll"
add_file site/index.html index.html
for file in site/zh/index.html site/en/index.html ROADMAP.html \
            examples/lakeside.zh-CN.pdf examples/lakeside.en-US.pdf
do
    add_file "$file" "$file"
done
git write-tree
