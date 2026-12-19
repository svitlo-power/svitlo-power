import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { InternalTokenGuard } from "./internal-token.guard.js";
import { InternalUsersService } from "./internal-users.service.js";
import {
  InternalErrorResponseDto,
  LoginHistoryResponseDto,
  LookupValueDto,
  MutationResponseDto,
  RecordLoginRequestDto,
  ReporterTokenResponseDto,
  SaveUserRequestDto,
  UserIdResponseDto,
  UserListQueryDto,
  UserProfileResponseDto,
  UserResponseDto,
} from "./internal-users.dto.js";

@ApiTags("internal-v1-users")
@ApiBearerAuth("internal-token")
@UseGuards(InternalTokenGuard)
@Controller("internal/v1")
export class InternalUsersController {
  constructor(private readonly users: InternalUsersService) {}

  @Get("users")
  @ApiOperation({
    summary: "List users; optional case-insensitive name and status filters.",
  })
  @ApiResponse({ status: 200, type: [UserResponseDto] })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async listUsers(@Query() query: UserListQueryDto) {
    return this.users.listUsers(query);
  }

  @Get("users/by-name/:name")
  @ApiOperation({
    summary: "Active user's safe profile projection, or null when absent.",
  })
  @ApiResponse({ status: 200, type: UserProfileResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async getUserByName(@Param("name") name: string) {
    return this.users.getUserByName(name);
  }

  @Get("users/:id/login-history")
  @ApiOperation({ summary: "Login history for a user, newest first." })
  @ApiResponse({ status: 200, type: [LoginHistoryResponseDto] })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async getLoginHistory(@Param("id") id: string) {
    return this.users.getLoginHistory(id);
  }

  @Get("users/:id")
  @ApiOperation({ summary: "Safe user record, or null when absent." })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async getUser(@Param("id") id: string) {
    return this.users.getUser(id);
  }

  @Get("lookups/:name")
  @ApiOperation({
    summary:
      "User lookup values; supported names are `user` and `reporter_user`.",
  })
  @ApiResponse({ status: 200, type: [LookupValueDto] })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async getLookupValues(@Param("name") name: string) {
    return this.users.getLookupValues(name);
  }

  @Post("users")
  @ApiOperation({
    summary: "Create a user; returns a one-time reset token for non-reporters.",
  })
  @ApiResponse({ status: 201, type: UserIdResponseDto })
  @ApiResponse({ status: 400, type: InternalErrorResponseDto })
  @ApiResponse({ status: 409, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async createUser(@Body() body: SaveUserRequestDto) {
    return this.users.createUser(body);
  }

  @Put("users/:id")
  @ApiOperation({ summary: "Update an existing user." })
  @ApiResponse({ status: 200, type: MutationResponseDto })
  @ApiResponse({ status: 400, type: InternalErrorResponseDto })
  @ApiResponse({ status: 404, type: InternalErrorResponseDto })
  @ApiResponse({ status: 409, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async updateUser(@Param("id") id: string, @Body() body: SaveUserRequestDto) {
    return this.users.updateUser(id, body);
  }

  @Delete("users/:id")
  @ApiOperation({ summary: "Delete an existing user." })
  @ApiResponse({ status: 200, type: MutationResponseDto })
  @ApiResponse({ status: 404, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async deleteUser(@Param("id") id: string) {
    return this.users.deleteUser(id);
  }

  @Post("users/:id/reporter-token")
  @ApiOperation({
    summary: "Generate and persist a reporter API token; return it once.",
  })
  @ApiResponse({ status: 201, type: ReporterTokenResponseDto })
  @ApiResponse({ status: 404, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async createReporterToken(@Param("id") id: string) {
    return this.users.createReporterToken(id);
  }

  @Delete("users/:id/reporter-token")
  @ApiOperation({ summary: "Delete a stored reporter API token." })
  @ApiResponse({ status: 200, type: MutationResponseDto })
  @ApiResponse({ status: 404, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async deleteReporterToken(@Param("id") id: string) {
    return this.users.deleteReporterToken(id);
  }

  @Post("login-history")
  @ApiOperation({ summary: "Record a login event." })
  @ApiResponse({ status: 201, type: LoginHistoryResponseDto })
  @ApiResponse({ status: 400, type: InternalErrorResponseDto })
  @ApiResponse({ status: 404, type: InternalErrorResponseDto })
  @ApiResponse({ status: 401, type: InternalErrorResponseDto })
  async recordLogin(@Body() body: RecordLoginRequestDto) {
    return this.users.recordLogin(body);
  }
}
