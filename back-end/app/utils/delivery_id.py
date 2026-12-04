"""Delivery id for one (message, scheduled tick) pair.

`delivery_id = sha256(template_id|recipient_id|scheduled_at_iso|params_json)[:16]`.

The fields are joined with an explicit separator: plain concatenation lets the
pairs `(ab, c)` and `(a, bc)` hash identically, which would let two different
ticks share a delivery record and silently drop one of them.

The id is derived from the message *identity* plus the scheduled tick, never
from the rendered content, so a re-render of the same tick dedups while a
content change under the same tick does not.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Mapping

SEPARATOR = "|"

DELIVERY_ID_LENGTH = 16


def compute_delivery_id(
    template_id: str,
    recipient_id: str,
    scheduled_at: datetime,
    params: Mapping[str, Any] | None = None,
) -> str:
    """Returns the 16-hex-char delivery id for one scheduled tick.

    `scheduled_at` is normalised to UTC ISO-8601 with seconds precision, so the
    same instant expressed in another offset hashes the same. `params` is
    serialised with sorted keys, so key order cannot change the id.
    """
    scheduled_at_iso = (
        scheduled_at.astimezone(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
    )
    params_json = json.dumps(
        params or {},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    payload = SEPARATOR.join(
        [template_id, recipient_id, scheduled_at_iso, params_json]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[
        :DELIVERY_ID_LENGTH
    ]


__all__: list[str] = ["compute_delivery_id", "SEPARATOR", "DELIVERY_ID_LENGTH"]