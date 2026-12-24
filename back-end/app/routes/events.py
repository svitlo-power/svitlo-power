import asyncio
import json
from fastapi import FastAPI, Depends
from fastapi_injector import Injected
from starlette.responses import StreamingResponse

from app.utils.jwt_dependencies import get_jwt_username, get_optional_auth_claims
from shared import BoundedQueue
from shared.services.events.service import EventsService


def register(app: FastAPI):
    @app.get("/api/events")
    async def events(
        claims: dict | None = Depends(get_optional_auth_claims),
        events = Injected(EventsService)
    ):
        q = BoundedQueue(maxsize=100)

        user = get_jwt_username(claims) if claims else None
        is_auth = user is not None

        events.add_public_client(q)
        if is_auth:
            events.add_private_client(q)

        async def event_generator():
            try:
                while True:
                    event = await q.async_get()
                    if event is None:
                        break

                    if event.private and not is_auth:
                        continue

                    if user:
                        event.user = user

                    yield f"data: {json.dumps(event.to_dict())}\n\n"
                    
                    if event.type == "shutdown":
                        await asyncio.sleep(0)
                        break
            finally:
                events.remove_client(q)

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )
