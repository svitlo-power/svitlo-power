import importlib.util
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from pymongo.errors import DuplicateKeyError

from shared.models.localizable_value import LocalizableValue
from shared.models.push_topic import PushTopic
from app.services.push.topics import DEFAULT_TOPICS


MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "migrations"


def load_migration(filename: str, module_name: str):
    spec = importlib.util.spec_from_file_location(module_name, MIGRATIONS_DIR / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_definitions_match_default_topics():
    migration = load_migration(
        "20261213170000_seed_default_push_topics.py",
        "seed_default_push_topics_definitions",
    )

    topics = migration.default_topics()

    assert [t.key for t in topics] == [d.key for d in DEFAULT_TOPICS]
    assert [t.order for t in topics] == list(range(len(DEFAULT_TOPICS)))
    for topic, definition in zip(topics, DEFAULT_TOPICS):
        assert topic.name.root == definition.name
        assert topic.description.root == definition.description
        assert topic.enabled is True


@pytest.mark.asyncio
async def test_seed_inserts_only_missing_topics():
    migration = load_migration(
        "20261213170000_seed_default_push_topics.py",
        "seed_default_push_topics_insert",
    )
    existing_keys = {DEFAULT_TOPICS[0].key, DEFAULT_TOPICS[1].key}

    async def find_one(query, session=None):
        if query["key"] in existing_keys:
            return PushTopic(key=query["key"], name={}, description={})
        return None

    insert = AsyncMock()

    with patch.object(PushTopic, "find_one", new=AsyncMock(side_effect=find_one)), \
         patch.object(PushTopic, "insert", new=insert):
        await migration.Forward.seed_default_push_topics.function(
            migration.Forward(),
            "session",
        )

    assert insert.await_count == len(DEFAULT_TOPICS) - len(existing_keys)


@pytest.mark.asyncio
async def test_seed_tolerates_concurrent_insert():
    migration = load_migration(
        "20261213170000_seed_default_push_topics.py",
        "seed_default_push_topics_race",
    )
    raced_key = DEFAULT_TOPICS[1].key
    attempted = []

    async def find_one(query, session=None):
        return None

    async def insert(self, session=None):
        attempted.append(self.key)
        if self.key == raced_key:
            raise DuplicateKeyError("E11000 duplicate key error")

    with patch.object(PushTopic, "find_one", new=AsyncMock(side_effect=find_one)), \
         patch.object(PushTopic, "insert", new=insert):
        await migration.Forward.seed_default_push_topics.function(
            migration.Forward(),
            "session",
        )

    # Every topic was attempted; the raced one was skipped, not fatal.
    assert attempted == [d.key for d in DEFAULT_TOPICS]


@pytest.mark.asyncio
async def test_backward_removes_only_untouched_seeds():
    migration = load_migration(
        "20261213170000_seed_default_push_topics.py",
        "seed_default_push_topics_backward",
    )
    seeded = migration.default_topics()
    untouched = seeded[0]
    touched = seeded[1]
    touched.enabled = False  # an admin toggled it after seeding
    renamed = seeded[2]
    renamed.name = LocalizableValue({"uk": "Адмінська назва", "en": "Admin name"})

    async def find_one(query, session=None):
        return {
            untouched.key: untouched,
            touched.key: touched,
            renamed.key: renamed,
        }.get(query["key"])

    deleted = []

    async def delete(self, session=None):
        deleted.append((self, session))

    with patch.object(PushTopic, "find_one", new=AsyncMock(side_effect=find_one)), \
         patch.object(PushTopic, "delete", new=delete):
        await migration.Backward.remove_seeded_push_topics.function(
            migration.Backward(),
            "session",
        )

    # Only the untouched seed was deleted (once, with the session); the
    # toggled and the renamed topics are admin-modified and preserved.
    assert deleted == [(untouched, "session")]
