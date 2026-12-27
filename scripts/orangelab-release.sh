#!/bin/bash
# Release script for the @orangelab/pulumi package.
# Builds and tests first, then bumps the version in both package.json files and
# package-lock.json, commits, and creates a git tag.
# Usage: npm run release <version> (e.g. npm run release 0.6.0)
set -e

VERSION=${1:?Usage: npm run release <version>}

# Guard: fail if working directory has uncommitted changes
if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "Error: Working directory has uncommitted changes"
    exit 1
fi

# Guard: a broken build must fail here, before the tag exists. Pushing the tag publishes to npm.
npm run build -w @orangelab/pulumi
npm test

# Guard: npm publishes without error even when the compiled code is missing
if ! npm pack --dry-run --json -w @orangelab/pulumi | grep -q '"dist/index.js"'; then
    echo "Error: dist/index.js is missing from the package"
    exit 1
fi

# Bump both version fields explicitly
sed -i 's/"version": ".*"/"version": "'"$VERSION"'"/' package.json
sed -i 's/"version": ".*"/"version": "'"$VERSION"'"/' packages/pulumi/package.json
node -e '
    const fs = require("fs");
    const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
    lock.version = process.argv[1];
    for (const path of ["", "packages/pulumi"]) lock.packages[path].version = process.argv[1];
    fs.writeFileSync("package-lock.json", JSON.stringify(lock, null, 4) + "\n");
' "$VERSION"

# Commit and tag
git add package.json packages/pulumi/package.json package-lock.json
git commit -m "chore(release): v$VERSION"
git tag "v$VERSION"

echo "Released v$VERSION. Run: git push && git push <remote> v$VERSION (the tag on GitHub publishes to npm)"
