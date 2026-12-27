#!/usr/bin/env bash
# Keep General Sans out of public source. Use the original static OTFs.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --fail --location --silent --show-error https://api.fontshare.com/v2/fonts/download/general-sans -o "$tmp/general.zip"
cd "$tmp"
unzip -jq general.zip '*/OTF/GeneralSans-Regular.otf' '*/OTF/GeneralSans-Medium.otf' '*/OTF/GeneralSans-Semibold.otf' '*/License/FFL.txt'
node --input-type=module <<'JS'
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
for (const [file,expected] of Object.entries({
  "FFL.txt": "145e7fe2429a3336ba215c070ef722000e01348a3e1baaa127e871bb5012f554",
  "GeneralSans-Medium.otf": "a4c6067d3415ab1ec2e17e6bd0406c0d3f7a28c707c5ddd85ca6458cabd3dbf0",
  "GeneralSans-Regular.otf": "f5cfd05c1dafa77e944670528a81958f7c21b7517bafd2a8796a3aa17e56b9ce",
  "GeneralSans-Semibold.otf": "6ad3ed9661df911b511135f494805704dea322dc2ae10a9620764f56df39c30b"
})) {
  if (createHash("sha256").update(readFileSync(file)).digest("hex") !== expected)
    throw new Error("Unexpected Fontshare download: " + file)
}
JS
cd - >/dev/null
mkdir -p fonts
cp "$tmp"/*.otf "$tmp"/FFL.txt fonts/
