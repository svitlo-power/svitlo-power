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

        app = _app(settings=settings, messages=MagicMock())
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

        app = _app(settings=settings, messages=MagicMock())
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

        app = _app(settings=settings, messages=MagicMock())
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

        app = _app(settings=settings, messages=MagicMock())
        with patch(
            "app.routes.message_preview.build_client",
            return_value=client_stub,
        ):
            TestClient(app).post("/api/messages/getPreview", json=PREVIEW_PAYLOAD)

        client_stub.close.assert_awaited_once()