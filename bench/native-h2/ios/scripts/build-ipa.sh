#!/usr/bin/env bash
# Builds H2Bench.xcodeproj and exports a development-signed .ipa.
# The replay benchmark script is bundled as a resource, so copy the current
# replay-bench.js into Resources/ before running this.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

TEAM="${H2_DEVELOPMENT_TEAM:-7YJQA645M2}"
BUILD_DIR="${H2_BUILD_DIR:-build}"

ruby tools/generate_project.rb
mkdir -p "$BUILD_DIR"

xcodebuild \
    -project H2Bench.xcodeproj \
    -scheme H2Bench \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$BUILD_DIR/H2Bench.xcarchive" \
    -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM" \
    archive

xcodebuild \
    -exportArchive \
    -archivePath "$BUILD_DIR/H2Bench.xcarchive" \
    -exportPath "$BUILD_DIR/export" \
    -exportOptionsPlist ExportOptions.plist \
    -allowProvisioningUpdates

echo "IPA: $PWD/$BUILD_DIR/export/H2Bench.ipa"
