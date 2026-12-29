import { Module } from "@nestjs/common";
import { OidcModule } from "../oidc/oidc.module.js";
import { InternalUsersController } from "./internal-users.controller.js";
import { InternalTokenGuard } from "./internal-token.guard.js";
import { InternalUsersService } from "./internal-users.service.js";

@Module({
  imports: [OidcModule],
  controllers: [InternalUsersController],
  providers: [InternalTokenGuard, InternalUsersService],
})
export class InternalUsersModule {}
