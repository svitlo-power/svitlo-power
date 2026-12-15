from beanie import free_fall_migration
from pymongo.errors import DuplicateKeyError

from shared.models.localizable_value import LocalizableValue
from shared.models.push_topic import PushTopic

# Mirrors DEFAULT_TOPICS in app/services/push/topics.py. Inlined so the
# migration stays self-contained (migrations must not depend on app code
# that may change after they have run).
DEFAULT_TOPICS = [
    (
        "announcements",
        {"uk": "Оголошення", "en": "Announcements"},
        {
            "uk": "Важливі повідомлення від адміністрації",
            "en": "Important messages from the administrators",
        },
    ),
    (
        "schedule_changes",
        {"uk": "Зміни графіка", "en": "Schedule changes"},
        {
            "uk": "Графік відключень оновлено або опубліковано на завтра",
            "en": "The outage schedule was updated or published for tomorrow",
        },
    ),
    (
        "outage_upcoming",
        {"uk": "Нагадування про відключення", "en": "Outage reminders"},
        {
            "uk": "Перед початком відключення за графіком",
            "en": "Before a scheduled outage starts",
        },
    ),
    (
        "emergency",
        {"uk": "Аварійні відключення", "en": "Emergency outages"},
        {
            "uk": "Коли діють аварійні відключення",
            "en": "When emergency outages are in effect",
        },
    ),
    (
        "power_status",
        {"uk": "Світло в будинках", "en": "Power in buildings"},
        {"uk": "Світло зникло або з’явилося", "en": "Power went out or came back"},
    ),
    (
        "battery_low",
        {"uk": "Низький заряд батареї", "en": "Low battery"},
        {
            "uk": "Батарея станції майже розряджена",
            "en": "The station battery is almost empty",
        },
    ),
]


def default_topics():
    return [
        PushTopic(
            key=key,
            name=LocalizableValue(name),
            description=LocalizableValue(description),
            order=order,
        )
        for order, (key, name, description) in enumerate(DEFAULT_TOPICS)
    ]


class Forward:
    @free_fall_migration(document_models=[PushTopic])
    async def seed_default_push_topics(self, session):
        # Insert only missing topics, by key: production already has every
        # built-in topic (seeded at startup until now), and existing rows
        # keep their admin-configured state and order untouched.
        for topic in default_topics():
            existing = await PushTopic.find_one(
                {"key": topic.key},
                session=session,
            )
            if existing is None:
                try:
                    await topic.insert(session=session)
                except DuplicateKeyError:
                    # Concurrent startup inserted the same key first; the
                    # unique index on `key` kept exactly one row.
                    continue


class Backward:
    @free_fall_migration(document_models=[PushTopic])
    async def remove_seeded_push_topics(self, session):
        # Remove only topics still exactly as seeded; a topic an admin has
        # since toggled or renamed is not ours to delete.
        for seeded in default_topics():
            existing = await PushTopic.find_one(
                {"key": seeded.key},
                session=session,
            )
            if (
                existing is not None
                and existing.name == seeded.name
                and existing.description == seeded.description
                and existing.enabled == seeded.enabled
                and existing.order == seeded.order
            ):
                await existing.delete(session=session)
