#!/usr/bin/env bash
set -euo pipefail

if [[ -n ${RECOVER_VERSION:-} ]]; then
  # Include drafts, which a lookup by tag can miss. Only a successful list
  # with no match permits creation. An API error must stop the recovery.
  state=$(gh api --paginate --slurp 'repos/{owner}/{repo}/releases?per_page=100' | node -e '
    const fs = require("node:fs");
    const { TAG, ARCHIVE } = process.env;
    function inspect(pages) {
      const releases = pages.flat().filter(r => r.tag_name === TAG);
      const [release] = releases;
      if (!release) return "absent";
      if (releases.length !== 1 || release.draft || release.prerelease) return "review";

      const assets = release.assets.filter(a => a.name === ARCHIVE);
      const [asset] = assets;
      if (!asset) return "upload";
      const bytes = fs.readFileSync(ARCHIVE);
      if (assets.length !== 1 || asset.state !== "uploaded" || asset.size !== bytes.length) return "review";
      const hash = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
      if (asset.digest && asset.digest !== "sha256:" + hash) return "review";
      return "complete";
    }
    console.log(inspect(JSON.parse(fs.readFileSync(0))));
  ')
  case "$state" in
    complete) echo "$TAG already has $ARCHIVE"; exit 0 ;;
    upload) gh release upload "$TAG" "$ARCHIVE"; exit 0 ;;
    absent) ;;
    *) echo "Inspect the existing release or archive for $TAG before retrying." >&2; exit 1 ;;
  esac
fi

gh release create "$TAG" "$ARCHIVE" --verify-tag --title "$TAG" --generate-notes
