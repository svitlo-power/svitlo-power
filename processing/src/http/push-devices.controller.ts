import {
  Body,
  Controller,
  HttpCode,
  NotFoundException,
  Post,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { AdminReadService } from "./admin-read.service.js";
import {
  PushDeviceAdminResponseDto,
  PushDeviceInvalidTokensRequestDto,
  PushDeviceRegisterRequestDto,
  PushDeviceSubscriptionsRequestDto,
  PushDeviceTokenRequestDto,
} from "./admin-read.dto.js";
import { ErrorResponseDto } from "./internal-api.dto.js";

const UNAUTHORIZED_DESCRIPTION =
  "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.";

/**
 * Push-device registration surface for the app-back-end.
 *
 * Mirrors the legacy back-end internal routes (`/internal/v1/app/push/devices*`)
 * so the app-back-end can point at Processing directly: register (upsert by
 * token), current (lookup by token), subscriptions (update), unregister
 * (delete). Semantics — defaults, dedupe, `lastSeen` refresh — follow
 * `PushService` in the legacy back-end.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1/push-devices")
export class PushDevicesController {
  constructor(private readonly adminReads: AdminReadService) {}

  @Post("register")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Register a device by token (creates it, or refreshes platform/language/appVersion/lastSeen).",
  })
  @ApiResponse({ status: 200, type: PushDeviceAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async registerDevice(@Body() body: PushDeviceRegisterRequestDto) {
    return this.adminReads.registerPushDevice(body);
  }

  @Post("current")
  @HttpCode(200)
  @ApiOperation({ summary: "Device by token, or 404 when unregistered." })
  @ApiResponse({ status: 200, type: PushDeviceAdminResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Device not registered.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getCurrentDevice(@Body() body: PushDeviceTokenRequestDto) {
    const device = await this.adminReads.getPushDeviceByToken(body.token);
    if (device === null) {
      throw new NotFoundException({
        message: "Device not registered",
        error: "Not Found",
        statusCode: 404,
      });
    }
    return device;
  }

  @Post("subscriptions")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Update a device's enabled flag, disabled topics and buildings, or 404 when unregistered.",
  })
  @ApiResponse({ status: 200, type: PushDeviceAdminResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Device not registered.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateSubscriptions(@Body() body: PushDeviceSubscriptionsRequestDto) {
    const device = await this.adminReads.updatePushDeviceSubscriptions(body);
    if (device === null) {
      throw new NotFoundException({
        message: "Device not registered",
        error: "Not Found",
        statusCode: 404,
      });
    }
    return device;
  }

  @Post("unregister")
  @HttpCode(200)
  @ApiOperation({ summary: "Remove a device by token." })
  @ApiResponse({ status: 200, schema: { example: { success: true } } })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async unregisterDevice(@Body() body: PushDeviceTokenRequestDto) {
    await this.adminReads.unregisterPushDevice(body.token);
    return { success: true };
  }

  @Post("invalid-tokens")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Purge devices whose FCM tokens were rejected; returns how many were removed.",
  })
  @ApiResponse({ status: 200, schema: { example: { removed: 2 } } })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteInvalidTokenDevices(
    @Body() body: PushDeviceInvalidTokensRequestDto,
  ) {
    return this.adminReads.deleteInvalidTokenDevices(body.tokens);
  }
}
