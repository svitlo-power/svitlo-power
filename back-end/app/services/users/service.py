import logging
from typing import List
import jwt
from injector import inject
from beanie import PydanticObjectId

from shared.models.user import User, ReportMode
from shared.models.login_history import LoginHistory
from shared.services.events.service import EventsService
from app.repositories import IUsersRepository, ILoginHistoryRepository
from app.settings import Settings
from shared.utils.key_generation import generate_api_token, generate_password_reset_token
from shared.utils.jwt_utils import create_access_token
from ..base import BaseService
from app.models.api import UserListResponseModel, LoginHistoryItemResponse


logger = logging.getLogger(__name__)


def _is_legacy_reporter_token(token: str | None) -> bool:
    if not token:
        return False
    try:
        header = jwt.get_unverified_header(token)
    except Exception:
        return False
    return header.get("alg") == "HS256"


@inject
class UsersService(BaseService):
    def __init__(
        self,
        settings: Settings,
        events: EventsService,
        users_repository: IUsersRepository,
        login_history_repository: ILoginHistoryRepository,
    ):
        super().__init__(events)
        self._settings = settings
        self._users_repository = users_repository
        self._login_history_repository = login_history_repository

    def _process_user(self, user: User) -> UserListResponseModel:
        return UserListResponseModel(
            id         = user.id,
            name       = user.name,
            isActive   = user.is_active,
            isReporter = user.is_reporter,
            apiKey     = user.api_key,
            hasApiKey  = user.api_key is not None,
            usesLegacyReporterToken = _is_legacy_reporter_token(user.api_key),
            reportMode = user.report_mode
        )

    async def get_user(self, user_name: str) -> UserListResponseModel:
        return self._process_user(await self._users_repository.get_user(user_name))

    async def get_users(self, all: bool) -> List[UserListResponseModel]:
        users = await self._users_repository.get_users(all)
        return [self._process_user(u) for u in users]

    def _process_login_history(self, history: LoginHistory) -> LoginHistoryItemResponse:
        return LoginHistoryItemResponse(
            id          = history.id,
            login_time  = history.login_time,
            ip_address  = history.ip_address,
        )

    async def get_login_history(
        self,
        user_id: PydanticObjectId
    ) -> List[LoginHistoryItemResponse]:
        histories = await self._login_history_repository.get_login_history(user_id)

        return [self._process_login_history(item) for item in histories]

    async def save_user(
        self,
        id: str,
        name: str,
        is_active: bool,
        is_reporter: bool,
        report_mode: ReportMode,
    ):
        try:
            user = await self._users_repository.get_user_by_id(id)

            if not user:
                """ User creation path """
                password_reset_token = None
                reset_token_expiration = None

                if not is_reporter:
                    password_reset_token, reset_token_expiration = generate_password_reset_token(3)

                user_id = await self._users_repository.create_user(
                    name,
                    is_active,
                    is_reporter,
                    password_reset_token,
                    reset_token_expiration,
                    report_mode,
                )

                return str(user_id), password_reset_token

            """ User edition path """
            await self._users_repository.update_user(
                id          = id,
                user_name   = name,
                is_active   = is_active,
                is_reporter = is_reporter,
                report_mode = report_mode,
            )
            return str(user.id), None
        except Exception as e:
            logger.error(f"Error updating user: {e}")
            return None, None

    async def delete_user(self, user_id: str):
        try:
            return await self._users_repository.delete_user(user_id)
        except Exception as e:
            logger.error(f"Error deleting user: {e}")
            return False

    async def create_reporter_token(self, user_id: str) -> str:
        user = await self._users_repository.get_user_by_id(user_id)
        if not user:
            raise ValueError("User not found")

        token = None
        if user.is_reporter:
            token = create_access_token(
                identity          = user.name,
                expires           = None,
                secret_key        = self._settings.JWT_SECRET_KEY,
                additional_claims = {
                    "is_reporter": True
                }
            )
        else:
            token = generate_api_token()
        await self._users_repository.save_user_api_key(user_id, token)
        return token

    async def delete_reporter_token(self, user_id: str):
        user = await self._users_repository.get_user_by_id(user_id)
        if not user:
            raise ValueError("User not found")

        return await self._users_repository.save_user_api_key(user_id, None)
