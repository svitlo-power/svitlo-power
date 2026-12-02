import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { InternalReadController } from "./internal-read.controller.js";
import { MessagePreviewController } from "./message-preview.controller.js";
import { MessagePreviewService } from "./message-preview.service.js";

/**
 * The Phase 6 `/internal/v1` surface.
 *
 * Importing this module is what puts the routes on the application, and
 * therefore what puts them in the generated OpenAPI document. It is additive:
 * no existing route changes and nothing is cut over.
 */
@Module({
  imports: [RepositoriesModule],
  controllers: [InternalReadController, MessagePreviewController],
  providers: [MessagePreviewService],
})
export class InternalApiModule {}
