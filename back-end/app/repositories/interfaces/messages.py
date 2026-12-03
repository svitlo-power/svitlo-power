from abc import ABC, abstractmethod
from typing import List

from beanie import PydanticObjectId

from shared.models.message import Message


class IMessagesRepository(ABC):

    @abstractmethod
    async def get_messages(self, all: bool = False, migrated: bool | None = None) -> List[Message]:
        """Loads messages, optionally narrowed to one delivery owner.

        `migrated` is the Phase 6.1 delivery gate: the Processor delivers
        `migrated=True` and the legacy `periodic_send` only `migrated=False`,
        so exactly one sender is live for any given message (#227). `None`
        returns both, which is what the admin list route wants.
        """
        ...

    @abstractmethod
    async def get_message(self, message_id: PydanticObjectId) -> Message:
        ...

    @abstractmethod
    async def save_state(self, message_id: PydanticObjectId, state: bool):
        ...

    @abstractmethod
    async def create(self, data: dict) -> Message:
        ...

    @abstractmethod
    async def update(self, message_id: PydanticObjectId, data: dict) -> Message:
        ...

    @abstractmethod
    async def set_last_sent(self, message_id: PydanticObjectId):
        ...