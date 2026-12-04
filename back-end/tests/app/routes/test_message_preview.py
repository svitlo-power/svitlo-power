"""Tests for app/routes/message_preview.py.

The proxy is a 1:1 port of the legacy `getPreview` route. With
`FEATURE_MESSAGE_PREVIEW_PROCESSING` off it must behave exactly as before; with
it on, the request is forwarded to the Processor and the response returned
unchanged.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes.message_preview import register
from shared.features import FeatureFlag, feature_flags


PREVIEW_PAYLOAD = {
    "id": "507f1f77bcf86cd799439011",
    "name": "Test",
    "messageTemplate": "Hello",
    "timeoutTemplate": "300",
    "stations": [],
    "language": "en",
}


def _app(settings=None, messages=None):
    app = FastAPI()
    register(app)

    injector = MagicMock()
    injector.get = MagicMock(
        side_effect=lambda cls: settings if cls.__name__ == "Settings" else messages
    )
    app.state.injector = injector
    return app


@pytest.fixture(autouse=True)
def reset_message_preview_flag():
    """Restores the flag after each case.

    `feature_flags` is a process-wide singleton, so a case that enables
    `MESSAGE_PREVIEW_PROCESSING` would otherwise change what the next one sees.
    """
    yield
    feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)


class TestMessagePreviewProxy:
    def test_register_adds_the_route(self):
        app = FastAPI()
        register(app)
        assert "/api/messages/getPreview" in [r.path for r in app.routes]

    def test_flag_off_serves_the_legacy_generator(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)

        preview = MagicMock()
        preview.success = True
        messages = MagicMock()
        messages.get_message_preview = AsyncMock(return_value=preview)

        app = _app(settings=MagicMock(), messages=messages)
        client = TestClient(app)
        response = client.post("/api/messages/getPreview", json=PREVIEW_PAYLOAD)

        assert response.status_code == 200
        messages.get_message_preview.assert_awaited_once()

    def test_flag_off_surfaces_a_render_error_as_500(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)

        messages = MagicMock()
        messages.get_message_preview = AsyncMock(side_effect=Exception("boom"))

        app = _app(settings=MagicMock(), messages=messages)
        client = TestClient(app)
        response = client.post("/api/messages/getPreview", json=PREVIEW_PAYLOAD)

        assert response.status_code == 500

    def test_flag_on_forwards_to_the_processor(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        settings = MagicMock()
        settings.PROCESSING_API_URL = "http://processing:8100"
        settings.INTERNAL_API_TOKEN = "token"
        settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        messages = MagicMock()
        messages.is_migrated = AsyncMock(return_value=True)

        app = _app(settings=settings, messages=messages)
        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            response = TestClient(app).post(
                "/api/messages/getPreview",
                json=PREVIEW_PAYLOAD,
            )

        assert response.status_code == 200
        path, payload = client_stub.post.await_args.args
        assert path == "/internal/v1/messages/preview"
        assert payload["messageTemplate"] == "Hello"
        # `id` is part of the legacy envelope.
        assert payload["id"] == "507f1f77bcf86cd799439011"

    def test_flag_on_omits_none_fields(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        settings = MagicMock()
        settings.PROCESSING_API_URL = "http://processing:8100"
        settings.INTERNAL_API_TOKEN = "token"
        settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        messages = MagicMock()
        messages.is_migrated = AsyncMock(return_value=True)

        app = _app(settings=settings, messages=messages)
        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            TestClient(app).post("/api/messages/getPreview", json=PREVIEW_PAYLOAD)

        _, payload = client_stub.post.await_args.args
        assert "shouldSendTemplate" not in payload
        assert "templateMacros" not in payload

    def test_flag_on_surfaces_a_processor_error_as_500(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        settings = MagicMock()
        settings.PROCESSING_API_URL = "http://processing:8100"
        settings.INTERNAL_API_TOKEN = "token"
        settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0

        client_stub = MagicMock()
        client_stub.post = AsyncMock(side_effect=Exception("processor down"))
        client_stub.close = AsyncMock()

        messages = MagicMock()
        messages.is_migrated = AsyncMock(return_value=True)

        app = _app(settings=settings, messages=messages)
        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            response = TestClient(app).post(
                "/api/messages/getPreview",
                json=PREVIEW_PAYLOAD,
            )

        assert response.status_code == 500

    def test_the_client_is_always_closed(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        settings = MagicMock()
        settings.PROCESSING_API_URL = "http://processing:8100"
        settings.INTERNAL_API_TOKEN = "token"
        settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0

        client_stub = MagicMock()
        client_stub.post = AsyncMock(side_effect=Exception("boom"))
        client_stub.close = AsyncMock()

        messages = MagicMock()
        messages.is_migrated = AsyncMock(return_value=True)

        app = _app(settings=settings, messages=messages)
        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            TestClient(app).post("/api/messages/getPreview", json=PREVIEW_PAYLOAD)

        client_stub.close.assert_awaited_once()


class TestPerMessageRouting:
    """Routing follows the stored message's own `migrated` flag.

    A legacy message is still written in Jinja2, so the Processor would fail
    on it with a `SyntaxError`. The flag alone cannot decide the engine; the
    message's content can.
    """

    def _messages(self, migrated):
        messages = MagicMock()
        messages.is_migrated = AsyncMock(return_value=migrated)
        messages.get_message_preview = AsyncMock(return_value=MagicMock(success=True))
        return messages

    def _settings(self):
        settings = MagicMock()
        settings.PROCESSING_API_URL = "http://processing:8100"
        settings.INTERNAL_API_TOKEN = "token"
        settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
        return settings

    def test_a_legacy_message_uses_the_python_generator(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        messages = self._messages(migrated=False)
        app = _app(settings=self._settings(), messages=messages)

        response = TestClient(app).post(
            "/api/messages/getPreview",
            json=PREVIEW_PAYLOAD,
        )

        assert response.status_code == 200
        messages.get_message_preview.assert_awaited_once()
        messages.is_migrated.assert_awaited_once()

    def test_a_migrated_message_uses_the_processor(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        messages = self._messages(migrated=True)
        app = _app(settings=self._settings(), messages=messages)

        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            response = TestClient(app).post(
                "/api/messages/getPreview",
                json=PREVIEW_PAYLOAD,
            )

        assert response.status_code == 200
        messages.get_message_preview.assert_not_awaited()
        client_stub.post.assert_awaited_once()

    def test_a_draft_uses_the_processor_without_a_lookup(self):
        """An unsaved draft has no stored content to consult."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        draft = {key: value for key, value in PREVIEW_PAYLOAD.items() if key != "id"}

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        messages = self._messages(migrated=False)
        app = _app(settings=self._settings(), messages=messages)

        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            response = TestClient(app).post("/api/messages/getPreview", json=draft)

        assert response.status_code == 200
        messages.is_migrated.assert_not_awaited()
        client_stub.post.assert_awaited_once()

    def test_an_unknown_id_is_treated_as_legacy(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        messages = self._messages(migrated=False)
        app = _app(settings=self._settings(), messages=messages)

        response = TestClient(app).post(
            "/api/messages/getPreview",
            json=PREVIEW_PAYLOAD,
        )

        assert response.status_code == 200
        messages.get_message_preview.assert_awaited_once()

    def test_flag_on_ignores_the_message_flag(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)

        messages = self._messages(migrated=True)
        app = _app(settings=self._settings(), messages=messages)

        response = TestClient(app).post(
            "/api/messages/getPreview",
            json=PREVIEW_PAYLOAD,
        )

        assert response.status_code == 200
        messages.get_message_preview.assert_awaited_once()
        messages.is_migrated.assert_not_awaited()

    def test_a_legacy_message_declared_javascript_uses_the_processor(self):
        """The case the stored flag cannot express.

        A legacy message being rewritten is not `migrated` until it is saved
        error-free, but its preview must already render as JavaScript. The
        sender's declaration is what makes that possible.
        """
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        payload = {**PREVIEW_PAYLOAD, "migrated": True}

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        messages = self._messages(migrated=False)
        app = _app(settings=self._settings(), messages=messages)

        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            response = TestClient(app).post("/api/messages/getPreview", json=payload)

        assert response.status_code == 200
        messages.get_message_preview.assert_not_awaited()
        # The stored flag is not consulted when the sender declared the engine.
        messages.is_migrated.assert_not_awaited()
        client_stub.post.assert_awaited_once()

    def test_a_migrated_message_declared_legacy_uses_the_python_generator(self):
        """An explicit declaration wins in both directions."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        payload = {**PREVIEW_PAYLOAD, "migrated": False}

        messages = self._messages(migrated=True)
        app = _app(settings=self._settings(), messages=messages)

        response = TestClient(app).post("/api/messages/getPreview", json=payload)

        assert response.status_code == 200
        messages.get_message_preview.assert_awaited_once()
        messages.is_migrated.assert_not_awaited()