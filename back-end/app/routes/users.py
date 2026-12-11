from typing import List
from fastapi import FastAPI, Depends, Request, HTTPException
from fastapi_injector import Injected
from app.services import UsersService
from app.settings import Settings
from app.routes.admin_reads import call_processing, via_processing
from app.utils.jwt_dependencies import jwt_required
from app.models.api import UserListResponseModel, LoginHistoryItemResponse
from beanie import PydanticObjectId
from shared.features import FeatureFlag

def register(app: FastAPI):

    @app.post("/api/users/users")
    async def get_users(
        current_user=Depends(jwt_required),
        users=Injected(UsersService),
        settings=Injected(Settings),
    ) -> List[UserListResponseModel]:
        current_name = current_user["sub"] if isinstance(current_user, dict) else current_user

        if via_processing(FeatureFlag.USERS_VIA_PROCESSING):
            # The Processing returns every domain user; the legacy route
            # hides the acting admin from their own list, so the proxy
            # applies the same filter to the forwarded payload.
            all_users = await call_processing(
                settings,
                "users.list",
                lambda client: client.get("/internal/v1/users"),
            )
            return [u for u in all_users if u.get("name") != current_name]

        users = await users.get_users(all=True)
        result = [u for u in users if u.name != current_name]

        return result

    @app.get("/api/users/login-history/{user_id}")
    async def get_login_history(
        user_id: PydanticObjectId,
        _=Depends(jwt_required),
        users=Injected(UsersService),
        settings=Injected(Settings),
    ) -> List[LoginHistoryItemResponse]:
        if via_processing(FeatureFlag.LOGIN_HISTORY_VIA_PROCESSING):
            # The Processing record also carries `userId`; the route's
            # response model strips it, as the legacy serialization does.
            return await call_processing(
                settings,
                "users.loginHistory",
                lambda client: client.get(f"/internal/v1/users/{user_id}/login-history"),
            )
        return await users.get_login_history(user_id)

    @app.put("/api/users/save")
    async def save_user(
        request: Request,
        _=Depends(jwt_required),
        users=Injected(UsersService)
    ):
        body = await request.json()

        id = body.get("id")
        name = body.get("name")
        is_active = body.get("isActive", True)
        is_reporter = body.get("isReporter", False)
        report_mode = body.get("reportMode", 'event')

        user_id, reset_token = await users.save_user(
            id, name, is_active, is_reporter, report_mode
        )

        return {
            "success": True,
            "id": user_id,
            "resetToken": reset_token,
        }

    @app.delete("/api/users/delete/{user_id}")
    async def delete_user(
        user_id: str,
        _=Depends(jwt_required),
        users = Injected(UsersService),
    ):
        success = await users.delete_user(user_id)

        if not success:
            raise HTTPException(status_code=404, detail="User not found")

        return { "success": True }

    @app.post("/api/users/generate-token/{user_id}")
    async def generate_token(
        user_id: str,
        _=Depends(jwt_required),
        users = Injected(UsersService),
    ):
        token = await users.create_reporter_token(user_id)

        if not token:
            raise HTTPException(status_code=500, detail="Failed to generate token")

        return { "success": True, "token": token }

    @app.delete("/api/users/delete-token/{user_id}")
    async def delete_token(
        user_id: str,
        _=Depends(jwt_required),
        users = Injected(UsersService),
    ):
        success = await users.delete_reporter_token(user_id)

        return { "success": success }
