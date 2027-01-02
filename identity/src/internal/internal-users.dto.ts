import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { OBJECT_ID_PATTERN } from "@svitlo-power/shared-typescript";
import { Transform } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from "class-validator";
import { IDENTITY_ROLES } from "../roles.js";

function IsReportModeValid(validationOptions?: ValidationOptions) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: "isReportModeValid",
      target: target.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(_value: unknown, args?: ValidationArguments) {
          const body = args?.object as {
            roles?: unknown;
            reportMode?: unknown;
          };
          const isReporter =
            Array.isArray(body.roles) && body.roles.includes("reporter");
          if (isReporter) {
            return body.reportMode === "ping" || body.reportMode === "event";
          }
          return body.reportMode === undefined || body.reportMode === null;
        },
        defaultMessage() {
          return "reportMode must be ping or event for reporters and null otherwise";
        },
      },
    });
  };
}

/** Safe admin read model. Stored API keys and password fields are never exposed. */
export class UserResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({
    enum: IDENTITY_ROLES,
    isArray: true,
    description: "Explicit Identity roles: admin and/or reporter.",
  })
  roles!: ("admin" | "reporter")[];
  @ApiProperty({
    description:
      "Whether a reporter token is stored; the token itself is omitted.",
  })
  hasApiKey!: boolean;
  @ApiProperty({
    description:
      "Whether the stored reporter token is the legacy HS256 token that must be regenerated.",
  })
  usesLegacyReporterToken!: boolean;
  @ApiProperty({ enum: ["ping", "event", null], nullable: true })
  reportMode!: "ping" | "event" | null;
}

/** Minimal profile projection used by the back-end auth profile endpoint. */
export class UserProfileResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class UserListQueryDto {
  @ApiPropertyOptional({ description: "Case-insensitive name substring." })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ enum: ["true", "false"] })
  @IsOptional()
  @Transform(({ value }) =>
    value === "true" ? true : value === "false" ? false : value,
  )
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    enum: IDENTITY_ROLES,
    description: "Filter users that have this role.",
  })
  @IsOptional()
  @IsIn(IDENTITY_ROLES)
  role?: "admin" | "reporter";
}

export class SaveUserRequestDto {
  @ApiProperty({ description: "Login name." })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @ApiProperty() @IsBoolean() isActive!: boolean;

  @ApiProperty({
    enum: IDENTITY_ROLES,
    isArray: true,
    description: "Explicit Identity roles: admin and/or reporter.",
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(IDENTITY_ROLES, { each: true })
  @IsReportModeValid()
  roles!: ("admin" | "reporter")[];

  @ApiPropertyOptional({
    enum: ["ping", "event"],
    nullable: true,
    description: "Required for reporters; null for other users.",
  })
  @IsOptional()
  @IsIn(["ping", "event"])
  reportMode?: "ping" | "event" | null;
}

export class UserIdResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({
    nullable: true,
    description: "One-time password-reset token for a newly-created user.",
  })
  resetToken!: string | null;
}

export class MutationResponseDto {
  @ApiProperty() success!: boolean;
  @ApiPropertyOptional() id?: string;
}

export class ReporterTokenResponseDto {
  @ApiProperty({ description: "Newly generated reporter token." })
  token!: string;
}

export class LoginHistoryResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() userId!: string;
  @ApiProperty({ type: String, format: "date-time" })
  loginTime!: string;
  @ApiProperty({ nullable: true }) ipAddress!: string | null;
}

export class RecordLoginRequestDto {
  @ApiProperty({ description: "Mongo user id." })
  @Matches(OBJECT_ID_PATTERN)
  userId!: string;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description: "Login timestamp; defaults to the current time.",
  })
  @IsOptional()
  @IsDateString()
  loginTime?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  ipAddress?: string | null;
}

export class LookupValueDto {
  @ApiProperty() value!: string;
  @ApiProperty() text!: string;
}

export class StartPasswordResetRequestDto {
  @ApiPropertyOptional({
    minimum: 0.1,
    description: "Token lifetime in hours.",
  })
  @IsOptional()
  @IsNumber()
  hours?: number;
}

export class PasswordResetResponseDto {
  @ApiProperty() resetToken!: string;
}

export class ChangePasswordRequestDto {
  @ApiProperty() @IsString() @MinLength(1) resetToken!: string;
  @ApiProperty() @IsString() @MinLength(1) newPassword!: string;
}

export class RenameUserRequestDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(255) name!: string;
}

export class InternalErrorResponseDto {
  @ApiProperty() statusCode!: number;
  @ApiProperty() message!: string | string[];
  @ApiProperty() error!: string;
}
