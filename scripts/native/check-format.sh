#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in
  swift) xcrun swift-format lint --strict --recursive packages/ios examples/ios/AppDelegate.swift ;;
  kotlin)
    jar="${RUNNER_TEMP:-/tmp}/kithwire-ktfmt-0.54.jar"
    if [ ! -f "$jar" ]; then
      curl -fL https://repo.maven.apache.org/maven2/com/facebook/ktfmt/0.54/ktfmt-0.54-jar-with-dependencies.jar -o "$jar"
    fi
    echo "5e7eb28a0b2006d1cefbc9213bfc73a8191ec2f85d639ec4fc4ec0cd04212e82  $jar" | shasum -a 256 -c -
    git ls-files -z 'packages/android/*.kt' 'packages/android/**/*.kt' | xargs -0 java -jar "$jar" --kotlinlang-style --dry-run --set-exit-if-changed
    ;;
  *) echo 'Usage: bash scripts/native/check-format.sh swift|kotlin' >&2; exit 1 ;;
esac
