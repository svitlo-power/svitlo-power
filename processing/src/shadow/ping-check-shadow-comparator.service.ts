import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../config/processing.config.js";
import { ExtDataRepository } from "../database/repositories/ext-data.repository.js";
import { MetricsService } from "../metrics/metrics.service.js";
import type { GridStateDecision } from "../ext-device/grid-state.js";

/** Outcome of one shadow comparison, for logs and tests. */
export interface PingCheckShadowResult {
  compared: boolean;
  /** Users whose derived state matched the legacy row. */
  matches: number;
  mismatches: number;
  reason?: "no-baseline" | "read-error";
}

/** How many mismatch samples to log per minute. */
const MISMATCH_LOG_LIMIT_PER_MINUTE = 10;

/**
 * Compares the Processor's derived grid state with the rows the legacy job
 * wrote.
 *
 * Shadow mode is the 7-day acceptance gate for #221: the Processor derives the
 * state and logs what it *would* have written, while the back-end stays the only
 * writer. A single divergent user blocks the cutover, so every mismatch is
 * counted and the first few per minute are logged with the user id.
 *
 * The comparison is deliberately read-only: it never writes `ExtData` and never
 * broadcasts, so a shadow deployment cannot influence the state it measures.
 */
@Injectable()
export class PingCheckShadowComparator {
  private readonly logger = new Logger(PingCheckShadowComparator.name);
  private mismatchLogs = 0;
  private windowStartedAt = Date.now();

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly extData: ExtDataRepository,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Compares one tick's decisions with the stored rows.
   *
   * A user with no stored row has no baseline: that is reported as
   * `no-baseline` rather than a mismatch, because the legacy job may simply not
   * have ticked yet.
   */
  async compare(
    decisions: readonly GridStateDecision[],
  ): Promise<PingCheckShadowResult> {
    if (!this.config.shadowModeEnabled) {
      return { compared: false, matches: 0, mismatches: 0 };
    }

    let matches = 0;
    let mismatches = 0;
    let baseless = 0;

    for (const decision of decisions) {
      let last;
      try {
        last = await this.extData.getLastExtDataByUserId(decision.userId);
      } catch (error) {
        this.logger.warn(
          `Shadow ping check skipped: ${(error as Error).message}`,
        );
        this.metrics.pingCheckShadow("read-error");
        return { compared: false, matches, mismatches, reason: "read-error" };
      }
      if (last === null) {
        baseless += 1;
        continue;
      }
      if (last.gridState === decision.active) matches += 1;
      else {
        mismatches += 1;
        this.metrics.pingCheckShadowMismatch();
        this.logMismatch(decision, last.gridState);
      }
    }

    if (baseless === decisions.length && decisions.length > 0) {
      // Nothing to compare against yet; the next tick will have a baseline.
      this.metrics.pingCheckShadow("no-baseline");
      return { compared: false, matches, mismatches, reason: "no-baseline" };
    }

    this.metrics.pingCheckShadow(mismatches === 0 ? "match" : "mismatch");
    if (mismatches > 0) {
      this.logger.warn(
        `Shadow ping check: ${mismatches}/${decisions.length} user(s) disagree with the legacy ExtData rows`,
      );
    }
    return { compared: true, matches, mismatches };
  }

  private logMismatch(decision: GridStateDecision, legacy: boolean): void {
    const now = Date.now();
    if (now - this.windowStartedAt > 60_000) {
      this.windowStartedAt = now;
      this.mismatchLogs = 0;
    }
    if (this.mismatchLogs >= MISMATCH_LOG_LIMIT_PER_MINUTE) return;
    this.mismatchLogs += 1;
    this.logger.warn(
      `Shadow ping check mismatch user=${decision.userId}: derived=${decision.active} legacy=${legacy}`,
    );
  }
}
