import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { identityConfig } from "../config/identity.config.js";

@Injectable()
export class InternalTokenGuard implements CanActivate {
  constructor(
    @Inject(identityConfig.KEY)
    private readonly config: ConfigType<typeof identityConfig>,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const expected = this.config.internalApiToken;
    if (!expected) {
      throw new UnauthorizedException("Internal API token is not configured");
    }

    const authorization = request.header("Authorization");
    if (!authorization?.startsWith("Bearer ")) {
      throw new UnauthorizedException("Invalid internal API token");
    }
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(authorization.slice("Bearer ".length));
    if (
      expectedBytes.length !== suppliedBytes.length ||
      !timingSafeEqual(expectedBytes, suppliedBytes)
    ) {
      throw new UnauthorizedException("Invalid internal API token");
    }
    return true;
  }
}
