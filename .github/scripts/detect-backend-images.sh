#!/usr/bin/env bash

set -euo pipefail

base_sha=$1
head_sha=$2

all_images='[{"image":"svitlo-power-back-end","dockerfile":"back-end/Dockerfile"},{"image":"svitlo-power-sse-back-end","dockerfile":"sse-back-end/Dockerfile"},{"image":"svitlo-power-grid-reporter","dockerfile":"grid-reporter/Dockerfile"},{"image":"svitlo-power-grid-reporter-legacy","dockerfile":"grid-reporter-legacy/Dockerfile"},{"image":"svitlo-power-app-back-end","dockerfile":"app-back-end/Dockerfile"},{"image":"svitlo-power-app-back-end-legacy","dockerfile":"app-back-end-legacy/Dockerfile"},{"image":"svitlo-power-processing","dockerfile":"processing/Dockerfile"},{"image":"svitlo-power-identity","dockerfile":"identity/Dockerfile"}]'

if [[ "$base_sha" =~ ^0+$ ]] || ! git cat-file -e "${base_sha}^{commit}" 2>/dev/null; then
  echo "matrix={\"include\":${all_images}}"
  exit 0
fi

changed_paths=$(git diff --name-only "$base_sha" "$head_sha")

if grep -Eq '^(docker-compose|\.github/workflows/backend-build\.yml$|\.github/scripts/detect-backend-images\.sh$|\.github/actions/(compute-image-version|cleanup-old-images)/)' <<<"$changed_paths"; then
  echo "matrix={\"include\":${all_images}}"
  exit 0
fi

other_shared_paths=$(grep '^shared/' <<<"$changed_paths" | grep -v '^shared/typescript/' || true)
if [[ -n "$other_shared_paths" ]]; then
  echo "matrix={\"include\":${all_images}}"
  exit 0
fi

images=()
grep -q '^back-end/' <<<"$changed_paths" && images+=('{"image":"svitlo-power-back-end","dockerfile":"back-end/Dockerfile"}')
grep -q '^sse-back-end/' <<<"$changed_paths" && images+=('{"image":"svitlo-power-sse-back-end","dockerfile":"sse-back-end/Dockerfile"}')
if grep -Eq '^(grid-reporter/|shared/typescript/|package\.json$|package-lock\.json$)' <<<"$changed_paths"; then
  images+=('{"image":"svitlo-power-grid-reporter","dockerfile":"grid-reporter/Dockerfile"}')
fi
grep -q '^grid-reporter-legacy/' <<<"$changed_paths" && images+=('{"image":"svitlo-power-grid-reporter-legacy","dockerfile":"grid-reporter-legacy/Dockerfile"}')
if grep -Eq '^(app-back-end/|shared/typescript/|package\.json$|package-lock\.json$)' <<<"$changed_paths"; then
  images+=('{"image":"svitlo-power-app-back-end","dockerfile":"app-back-end/Dockerfile"}')
fi
if grep -Eq '^(processing/|shared/typescript/|package\.json$|package-lock\.json$)' <<<"$changed_paths"; then
  images+=('{"image":"svitlo-power-processing","dockerfile":"processing/Dockerfile"}')
fi
grep -q '^app-back-end-legacy/' <<<"$changed_paths" && images+=('{"image":"svitlo-power-app-back-end-legacy","dockerfile":"app-back-end-legacy/Dockerfile"}')
if grep -Eq '^(identity/|shared/typescript/|package\.json$|package-lock\.json$)' <<<"$changed_paths"; then
  images+=('{"image":"svitlo-power-identity","dockerfile":"identity/Dockerfile"}')
fi

matrix=$(IFS=,; echo "${images[*]}")
echo "matrix={\"include\":[${matrix}]}"