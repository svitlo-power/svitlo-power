import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { OBJECT_ID_PATTERN } from "@svitlo-power/shared-typescript";
import { AcceptsAlias } from "../http/aliases.js";

export class DeviceRegistrationDto {
  @ApiProperty({ minLength: 1, maxLength: 4096, writeOnly: true })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;

  @ApiProperty({ enum: ["android", "ios", "web"] })
  @IsIn(["android", "ios", "web"])
  platform!: "android" | "ios" | "web";

  @ApiPropertyOptional({ default: "uk" })
  @IsOptional()
  @IsString()
  language = "uk";

  @ApiPropertyOptional()
  @AcceptsAlias("appVersion", "app_version")
  @IsOptional()
  @IsString()
  appVersion?: string;
}

export class DeviceTokenDto {
  @ApiProperty({ minLength: 1, maxLength: 4096, writeOnly: true })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;
}

export class DeviceSubscriptionsDto extends DeviceTokenDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled = true;

  @ApiPropertyOptional({ type: [String], default: [] })
  @AcceptsAlias("disabledTopics", "disabled_topics", () => [])
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  disabledTopics: string[] = [];

  @ApiPropertyOptional({ type: [String], default: [] })
  @IsOptional()
  @IsArray()
  @Matches(OBJECT_ID_PATTERN, { each: true })
  buildings: string[] = [];
}
