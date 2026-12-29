"""Feature flag infrastructure."""
from dataclasses import dataclass, field
from typing import Optional
from enum import Enum
import os


class FeatureFlag(str, Enum):
    """Feature flags for migration phases."""
    # Phase 1: Dashboard snapshot publishing
    DASHBOARD_SNAPSHOT_PUBLISH = "dashboard_snapshot_publish"

    # Public dashboard switches to post-publish dashboard_updated events
    DASHBOARD_UPDATED_EVENT = "dashboard_updated_event"

    # App-backend reads from the Redis dashboard snapshot
    APP_BACKEND_DASHBOARD_SNAPSHOT_READS = "app_backend_dashboard_snapshot_reads"
    
    # Phase 3: SSE migration
    BACKEND_SSE_REDIS = "backend_sse_redis"
    APP_BACKEND_SSE_REDIS = "app_backend_sse_redis"
    
    # Phase 4-5: Processing service
    PROCESSING_SHADOW_MODE = "processing_shadow_mode"
    # Phase 5: Processing publishes the snapshot to the production keys
    PROCESSING_PUBLISH_ENABLED = "processing_publish_enabled"
    # Phase 6: Capability migration
    MESSAGE_PREVIEW_PROCESSING = "message_preview_processing"
    ADMIN_CRUD_PROCESSING = "admin_crud_processing"
    # Phase 6.2a (#217): per-resource admin-read cutover flags. Each flag
    # moves one resource's admin reads from direct MongoDB access in the
    # back-end to the Processing HTTP API; flipping it off restores the
    # legacy read with no deploy. Unset means false (legacy MongoDB read).
    BUILDINGS_VIA_PROCESSING = "buildings_via_processing"
    STATIONS_VIA_PROCESSING = "stations_via_processing"
    OUTAGE_SCHEDULES_VIA_PROCESSING = "outage_schedules_via_processing"
    USERS_VIA_PROCESSING = "users_via_processing"
    BOTS_VIA_PROCESSING = "bots_via_processing"
    CHATS_VIA_PROCESSING = "chats_via_processing"
    MESSAGES_VIA_PROCESSING = "messages_via_processing"
    EXT_DATA_VIA_PROCESSING = "ext_data_via_processing"
    EXT_DEVICES_VIA_PROCESSING = "ext_devices_via_processing"
    PUSH_TOPICS_VIA_PROCESSING = "push_topics_via_processing"
    POWER_LOGS_VIA_PROCESSING = "power_logs_via_processing"
    SETTINGS_VIA_PROCESSING = "settings_via_processing"
    DASHBOARD_CONFIG_VIA_PROCESSING = "dashboard_config_via_processing"
    # Remaining DB reads (#217 follow-up): live summaries, stations-data
    # series, station-connections, lookups, push-device admin list,
    # login-history, visit stats and the auth profile read.
    BUILDING_SUMMARIES_VIA_PROCESSING = "building_summaries_via_processing"
    STATIONS_DATA_VIA_PROCESSING = "stations_data_via_processing"
    STATION_CONNECTIONS_VIA_PROCESSING = "station_connections_via_processing"
    LOOKUPS_VIA_PROCESSING = "lookups_via_processing"
    PUSH_DEVICES_VIA_PROCESSING = "push_devices_via_processing"
    LOGIN_HISTORY_VIA_PROCESSING = "login_history_via_processing"
    VISIT_STATS_VIA_PROCESSING = "visit_stats_via_processing"
    AUTH_PROFILE_VIA_PROCESSING = "auth_profile_via_processing"
    # Phase 6.3b: the Yasno outage-schedule fetch has its own flag, separate
    # from admin CRUD, so it can cut over (and roll back) independently.
    # Unset means false: the back-end owns the fetch.
    OUTAGE_SCHEDULE_FETCH_PROCESSING = "outage_schedule_fetch_processing"
    DEYE_POLLING_PROCESSING = "deye_polling_processing"
    # The scheduled ext-device ping check moves to the Processing; the
    # device-facing POST /api/ext-device/ping route stays on the back-end.
    PING_CHECK_PROCESSING = "ping_check_processing"
    CLEANUP_PROCESSING = "cleanup_processing"
    MESSAGE_DELIVERY_PROCESSING = "message_delivery_processing"
    
    # Phase 7: Identity
    IDENTITY_SERVICE = "identity_service"
    USERS_VIA_IDENTITY = "users_via_identity"
    LOGIN_HISTORY_VIA_IDENTITY = "login_history_via_identity"
    # Phase 7.6: BFF-managed Admin UI OIDC login. Off restores legacy login.
    ADMIN_UI_OIDC_ENABLED = "admin_ui_oidc_enabled"
    # Phase 7.9 (#265): accept legacy HS256 reporter tokens during migration.
    # Default on; set false to retire the legacy reporter auth path.
    LEGACY_REPORTER_AUTH_ENABLED = "legacy_reporter_auth_enabled"
    
    # Phase 8: App separation
    PUBLIC_ADMIN_SEPARATION = "public_admin_separation"


@dataclass
class FeatureFlagConfig:
    """Configuration for a feature flag."""
    flag: FeatureFlag
    enabled: bool = False
    description: str = ""
    rollout_percentage: int = 100  # 0-100
    environments: list[str] = field(default_factory=lambda: ["production", "staging", "development"])


class FeatureFlags:
    """Feature flag manager."""

    # Flags that must remain enabled when their env var is absent.
    _DEFAULT_ENABLED = {
        FeatureFlag.LEGACY_REPORTER_AUTH_ENABLED,
    }
    
    def __init__(self):
        self._flags: dict[FeatureFlag, FeatureFlagConfig] = {}
        self._load_from_env()
    
    def _load_from_env(self):
        """Load feature flags from environment variables."""
        for flag in FeatureFlag:
            env_var = f"FEATURE_{flag.value.upper()}"
            default = "true" if flag in self._DEFAULT_ENABLED else "false"
            enabled = os.getenv(env_var, default).lower() == "true"
            
            rollout_env = f"FEATURE_{flag.value.upper()}_ROLLOUT"
            rollout = int(os.getenv(rollout_env, "100"))
            
            self._flags[flag] = FeatureFlagConfig(
                flag=flag,
                enabled=enabled,
                rollout_percentage=rollout,
            )
    
    def is_enabled(self, flag: FeatureFlag, context: Optional[dict] = None) -> bool:
        """Check if a feature flag is enabled."""
        config = self._flags.get(flag)
        if not config:
            return False
        
        if not config.enabled:
            return False
        
        # Check rollout percentage
        if config.rollout_percentage < 100:
            # Simple deterministic rollout based on context
            if context and "user_id" in context:
                user_hash = hash(str(context["user_id"])) % 100
                return user_hash < config.rollout_percentage
            elif context and "request_id" in context:
                req_hash = hash(str(context["request_id"])) % 100
                return req_hash < config.rollout_percentage
            else:
                # Default to enabled for non-user contexts (e.g., scheduled jobs)
                return True
        
        return True
    
    def get_config(self, flag: FeatureFlag) -> Optional[FeatureFlagConfig]:
        """Get feature flag configuration."""
        return self._flags.get(flag)
    
    def set_enabled(self, flag: FeatureFlag, enabled: bool):
        """Set feature flag enabled state (runtime override)."""
        if flag in self._flags:
            self._flags[flag].enabled = enabled
        else:
            self._flags[flag] = FeatureFlagConfig(flag=flag, enabled=enabled)
    
    def get_all_flags(self) -> dict[str, bool]:
        """Get all flags as a dict of flag_name -> enabled."""
        return {flag.value: config.enabled for flag, config in self._flags.items()}


# Global instance
feature_flags = FeatureFlags()