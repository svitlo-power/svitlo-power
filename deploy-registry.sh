#!/bin/bash
set -euo pipefail

# Registry-aware production deploy script for svitlo-power.
#
# Usage:
#   Deploy normally: ./deploy-registry.sh
#   Deploy with custom tag: ./deploy-registry.sh v1.2.3
#
# Reads registry credentials from .env (loaded by docker-compose).
# Falls back to local build (deploy.sh) if any registry pull fails.
#
# Images pulled from registry (matching docker-compose.yml image names):
#   - svitlo-power-back-end (back-end)
#   - svitlo-power-sse-back-end (sse-back-end)
#   - svitlo-power-grid-reporter (grid-reporter)
#   - svitlo-power-app-back-end (app-back-end)
#   - svitlo-power-processing (processing)
#   - svitlo-power-identity (Identity OIDC service)
#   - svitlo-power-front-end (public app-v2 frontend)
#   - svitlo-power-admin-front-end (React admin frontend)
# Note: svitlo-power-migrate uses same image as svitlo-power-back-end

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_ROOT"

# --- Check deploy.sh exists (fallback) ------------------------------------
DEPLOY_SH_FOUND=false
if [ -x "$REPO_ROOT/deploy.sh" ]; then
    DEPLOY_SH_FOUND=true
fi

# --- Determine tag ---------------------------------------------------------
TAG="${1:-latest}"

# --- Check .env exists (used by docker-compose) ---------------------------
ENV_FILE="$REPO_ROOT/.env"
if [ ! -f "$ENV_FILE" ]; then
    echo "Error: .env not found. Create it from .env.sample first."
    echo "Falling back to local build deploy.sh..."
    if [ "$DEPLOY_SH_FOUND" = true ]; then
        exec bash "$REPO_ROOT/deploy.sh" "$@"
    else
        echo "Error: deploy.sh not found or not executable. Cannot fallback."
        exit 1
    fi
fi

# --- Registry login --------------------------------------------------------
# Registry credentials can be in .env or provided via environment
if [ -z "${REGISTRY_URL:-}" ]; then
    # Try to load from .env
    if grep -q '^REGISTRY_URL=' "$ENV_FILE"; then
        set -a
        # shellcheck source=/dev/null
        source "$ENV_FILE"
        set +a
    fi
fi

if [ -z "${REGISTRY_URL:-}" ] || [ -z "${REGISTRY_USERNAME:-}" ] || [ -z "${REGISTRY_PASSWORD:-}" ]; then
    echo "Error: REGISTRY_URL, REGISTRY_USERNAME, or REGISTRY_PASSWORD not set."
    echo "Add them to .env or export them in environment."
    echo "Falling back to local build deploy.sh..."
    if [ "$DEPLOY_SH_FOUND" = true ]; then
        exec bash "$REPO_ROOT/deploy.sh" "$@"
    else
        echo "Error: deploy.sh not found or not executable. Cannot fallback."
        exit 1
    fi
fi

echo "Logging in to registry $REGISTRY_URL..."
if ! echo "$REGISTRY_PASSWORD" | docker login "$REGISTRY_URL" -u "$REGISTRY_USERNAME" --password-stdin; then
    echo "Error: Registry login failed."
    echo "Falling back to local build deploy.sh..."
    if [ "$DEPLOY_SH_FOUND" = true ]; then
        exec bash "$REPO_ROOT/deploy.sh" "$@"
    else
        echo "Error: deploy.sh not found or not executable. Cannot fallback."
        exit 1
    fi
fi

# --- Pull images -----------------------------------------------------------
# Pull all custom images from registry with the specified tag
# Image names now match docker-compose.yml (no retag needed)
echo "Pulling images with tag: $TAG"

IMAGES=(
    "svitlo-power-back-end"
    "svitlo-power-sse-back-end"
    "svitlo-power-grid-reporter"
    "svitlo-power-app-back-end"
    "svitlo-power-processing"
    "svitlo-power-identity"
)

for IMAGE in "${IMAGES[@]}"; do
    FULL_IMAGE="$REGISTRY_URL/$IMAGE:$TAG"
    echo "Pulling $FULL_IMAGE..."
    if ! docker pull "$FULL_IMAGE"; then
        echo "Error: Failed to pull $FULL_IMAGE from $REGISTRY_URL."
        echo "Falling back to local build deploy.sh..."
        if [ "$DEPLOY_SH_FOUND" = true ]; then
            exec bash "$REPO_ROOT/deploy.sh" "$@"
        else
            echo "Error: deploy.sh not found or not executable. Cannot fallback."
            exit 1
        fi
    fi
done

read_env_value() {
    local name="$1"
    sed -n "s/^${name}=//p" "$ENV_FILE" | tail -n 1
}

PUBLIC_FRONTEND_TAG="${PUBLIC_FRONTEND_TAG:-$(read_env_value PUBLIC_FRONTEND_TAG)}"
PUBLIC_FRONTEND_TAG="${PUBLIC_FRONTEND_TAG:-latest}"
ADMIN_FRONTEND_TAG="${ADMIN_FRONTEND_TAG:-$(read_env_value ADMIN_FRONTEND_TAG)}"
ADMIN_FRONTEND_TAG="${ADMIN_FRONTEND_TAG:-latest}"

for IMAGE_AND_TAG in \
    "svitlo-power-front-end:$PUBLIC_FRONTEND_TAG" \
    "svitlo-power-admin-front-end:$ADMIN_FRONTEND_TAG"; do
    FULL_IMAGE="$REGISTRY_URL/$IMAGE_AND_TAG"
    echo "Pulling $FULL_IMAGE..."
    if ! docker pull "$FULL_IMAGE"; then
        echo "Error: Failed to pull $FULL_IMAGE from $REGISTRY_URL."
        echo "Falling back to local build deploy.sh..."
        if [ "$DEPLOY_SH_FOUND" = true ]; then
            exec bash "$REPO_ROOT/deploy.sh" "$@"
        else
            echo "Error: deploy.sh not found or not executable. Cannot fallback."
            exit 1
        fi
    fi
done

# Also pull base images used in docker-compose (redis)
echo "Pulling base images..."
docker pull redis:7 || true

# --- Stop existing containers ---------------------------------------------
echo "Stopping existing containers..."
docker compose down || { echo "Failed to stop containers"; exit 1; }

# --- Start containers with pulled images ----------------------------------
echo "Starting containers with registry images (tag: $TAG)..."
# Export TAG and REGISTRY_URL so docker-compose can use them
export TAG
export REGISTRY_URL
export PUBLIC_FRONTEND_TAG
export ADMIN_FRONTEND_TAG
# Read SSE_SCALE from .env, fallback to 3
SSE_SCALE="${SSE_SCALE:-3}"
docker compose --profile identity up -d --scale svitlo-power-sse-back-end="${SSE_SCALE}" || { echo "Failed to start containers"; exit 1; }

echo "Deployment successful!"

# --- Cleanup ---------------------------------------------------------------
echo "Cleaning up unused Docker resources..."
docker container prune -f
docker image prune -a -f
echo "Cleanup complete."