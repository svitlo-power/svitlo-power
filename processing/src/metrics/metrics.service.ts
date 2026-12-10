import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "@prometheus-io/client";
import { processingConfig } from "../config/processing.config.js";

/**
 * Owns the Prometheus registry.
 *
 * The snapshot/refresh metric names match the Python producer so the existing
 * Grafana dashboards and alerts keep working after the cutover. While shadow
 * mode is active both services export them, so every panel and alert has to
 * filter on `job`; the shadow-only metrics carry a `processing_shadow_`
 * prefix and never collide.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly buildDuration = new Histogram({
    name: "dashboard_snapshot_build_duration_seconds",
    help: "Time spent building dashboard snapshot",
    buckets: [0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0],
    registers: [this.registry],
  });
  private readonly publishDuration = new Histogram({
    name: "dashboard_snapshot_publish_duration_seconds",
    help: "Time spent publishing dashboard snapshot to Redis",
    buckets: [0.01, 0.05, 0.1, 0.5, 1.0, 2.0, 5.0],
    registers: [this.registry],
  });
  private readonly epoch = new Gauge({
    name: "dashboard_snapshot_epoch",
    help: "Current dashboard snapshot epoch (producer start time in milliseconds)",
    registers: [this.registry],
  });
  private readonly version = new Gauge({
    name: "dashboard_snapshot_version",
    help: "Current dashboard snapshot version within epoch",
    registers: [this.registry],
  });
  private readonly ageSeconds = new Gauge({
    name: "dashboard_snapshot_age_seconds",
    help: "Age of current dashboard snapshot in seconds",
    registers: [this.registry],
  });
  private readonly writeErrors = new Counter({
    name: "dashboard_snapshot_write_errors_total",
    help: "Total number of dashboard snapshot write errors",
    labelNames: ["error_type"],
    registers: [this.registry],
  });
  private readonly refreshRequests = new Counter({
    name: "dashboard_refresh_requests_total",
    help: "Total number of dashboard refresh requests",
    labelNames: ["reason"],
    registers: [this.registry],
  });
  private readonly refreshCoalesced = new Counter({
    name: "dashboard_refresh_coalesced_total",
    help: "Total number of coalesced refresh requests",
    registers: [this.registry],
  });
  private readonly refreshNotifications = new Counter({
    name: "processing_refresh_notifications_total",
    help: "Snapshot refresh notifications received from the legacy back-end",
    labelNames: ["reason"],
    registers: [this.registry],
  });
  private readonly refreshNotificationErrors = new Counter({
    name: "processing_refresh_notification_errors_total",
    help: "Snapshot refresh notifications whose build failed",
    labelNames: ["reason"],
    registers: [this.registry],
  });
  /**
   * Version that acknowledged the last notification, created on first write.
   *
   * Registered eagerly it would export `0`, which reads as "version 0 is
   * current" instead of "no notification yet".
   */
  private refreshAcknowledgedVersion: Gauge<string> | null = null;
  private refreshAcknowledgedAt: Gauge<string> | null = null;

  private readonly shadowParity = new Gauge({
    name: "processing_shadow_parity_rate",
    help: "Field-level parity between the Processing and legacy snapshots",
    registers: [this.registry],
  });
  private readonly shadowMismatches = new Counter({
    name: "processing_shadow_mismatch_total",
    help: "Field-level mismatches found while comparing snapshots",
    // The field label is the bare key (for example `batteryPercent`), never
    // `buildings[<index>].<key>`: the index would make the label cardinality
    // grow with the number of buildings.
    labelNames: ["section", "field"],
    registers: [this.registry],
  });
  private readonly shadowComparisons = new Counter({
    name: "processing_shadow_comparisons_total",
    help: "Shadow comparisons by outcome",
    labelNames: ["result"],
    registers: [this.registry],
  });
  private readonly shadowSkew = new Gauge({
    name: "processing_shadow_comparison_skew_seconds",
    help: "Age difference between the compared production and shadow snapshots",
    registers: [this.registry],
  });
  private readonly shadowModeEnabled = new Gauge({
    name: "processing_shadow_mode_enabled",
    help: "1 when shadow mode is enabled on this instance, 0 otherwise",
    registers: [this.registry],
  });
  private readonly shadowLeaseHeld = new Gauge({
    name: "processing_shadow_lease_held",
    help: "1 while this instance holds the shadow lease, 0 otherwise",
    registers: [this.registry],
  });
  /**
   * Held state of the message delivery lease.
   *
   * A separate series from the snapshot lease: the two are independent
   * singleton jobs with independent fences, so one gauge could not say which
   * one this replica is actually doing.
   */
  private readonly messageDeliveryLeaseHeld = new Gauge({
    name: "processor_capability_message_delivery_lease_held",
    help: "1 while this instance holds the message delivery lease, 0 otherwise",
    registers: [this.registry],
  });
  /** Held state of the ext-device ping check lease (#221). */
  private readonly pingCheckLeaseHeld = new Gauge({
    name: "processor_capability_ping_check_lease_held",
    help: "1 while this instance holds the ping check lease, 0 otherwise",
    registers: [this.registry],
  });
  /** Held state of the retention cleanup lease (#220). */
  private cleanupLeaseHeld: Gauge<string> | null = null;
  private deyePollingLeaseHeld: Gauge<string> | null = null;
  private outageScheduleFetchLeaseHeld: Gauge<string> | null = null;
  private readonly publishEnabled = new Gauge({
    name: "processing_publish_enabled",
    help: "1 when this instance publishes to the production snapshot keys, 0 otherwise",
    registers: [this.registry],
  });
  /**
   * Timestamp gauge behind `shadowLastComparison`, created on first write.
   *
   * A registered gauge is exported as `0`, and an epoch-0 timestamp makes
   * `time() - ts` exceed any freshness threshold. While shadow mode is off the
   * series is therefore absent rather than misleading, and the alert's `and`
   * filters keep it out of the rule anyway.
   *
   * The gauge is cached per registry because `@prometheus-io/client` keeps a
   * module-level metric registry: a second `MetricsService` (tests, or a second
   * app in one process) cannot register the same name again.
   */
  private shadowLastComparisonGauges = new WeakMap<Registry, Gauge<string>>();
  private readonly leaseAcquired = new Counter({
    name: "processing_lease_acquired_total",
    help: "Times a lease has been acquired",
    // Scoped by lease: the snapshot and message delivery fences are
    // independent, so a single counter could not say which one churns.
    labelNames: ["lease"],
    registers: [this.registry],
  });
  private readonly leaseLost = new Counter({
    name: "processing_lease_lost_total",
    help: "Times a lease has been lost",
    labelNames: ["lease"],
    registers: [this.registry],
  });
  private readonly jobExecutions = new Counter({
    name: "processing_job_executions_total",
    help: "Scheduled job executions by outcome",
    // `job` is reserved by Prometheus for the scrape target and is renamed to
    // `exported_job` on the wire, which breaks `sum by (job, ...)` queries.
    labelNames: ["job_name", "result"],
    registers: [this.registry],
  });
  private readonly jobDuration = new Histogram({
    name: "processing_job_duration_seconds",
    help: "Scheduled job execution duration",
    labelNames: ["job_name"],
    buckets: [0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0, 60.0],
    registers: [this.registry],
  });
  private readonly messageDeliveryDuration = new Histogram({
    name: "processor_capability_message_delivery_duration_seconds",
    help: "Time spent handling one message delivery request",
    buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0],
    registers: [this.registry],
  });
  private readonly messageDeliveryTotal = new Counter({
    name: "processor_capability_message_delivery_total",
    help: "Message deliveries by outcome",
    labelNames: ["result"],
    registers: [this.registry],
  });
  private readonly messageDeliveryCutover = new Gauge({
    name: "processor_capability_message_delivery_cutover_status",
    help: "1 when the Processor owns message delivery, 0 while the legacy job does",
    registers: [this.registry],
  });
  /**
   * Ping check series, created on first write.
   *
   * `@prometheus-io/client` keeps a module-level metric registry, so an eagerly
   * registered metric cannot be registered a second time: a second
   * `MetricsService` (tests, or a second app in one process) would throw. These
   * are therefore cached per registry and created lazily, exactly like
   * `shadowLastComparisonGauges` above.
   */
  private pingCheckDuration: Histogram<string> | null = null;
  private pingCheckErrors: Counter<string> | null = null;
  private pingCheckCutover: Gauge<string> | null = null;
  private pingCheckBroadcasts: Counter<string> | null = null;
  private pingCheckShadowTotal: Counter<string> | null = null;
  private pingCheckShadowMismatches: Counter<string> | null = null;
  private pingCheckShadowComparable: Gauge<string> | null = null;
  /**
   * Timestamp of the last shadow comparison, created on first write.
   *
   * Registered eagerly it would export `0`, and `time() - 0` exceeds any
   * freshness threshold, so the series is absent until a comparison happens.
   */
  private pingCheckShadowLastGauge: Gauge<string> | null = null;

  constructor(
    @Inject(processingConfig.KEY) config: ConfigType<typeof processingConfig>,
  ) {
    collectDefaultMetrics({ register: this.registry });
    // An unset gauge is exported as `0`, not as a missing series, so both
    // shadow gauges have to be seeded explicitly: otherwise "no sample yet"
    // reads as 0% parity and as an epoch-0 comparison timestamp, which is what
    // made the freshness alert fire on every restart and on every standby.
    this.shadowParity.set(Number.NaN);
    this.shadowModeEnabled.set(config.shadowModeEnabled ? 1 : 0);
    this.shadowLeaseHeld.set(0);
    this.messageDeliveryLeaseHeld.set(0);
    this.pingCheckLeaseHeld.set(0);
    this.publishEnabled.set(config.publishEnabled ? 1 : 0);
    // The Processor owns delivery while the inverted legacy gate is off, which
    // is the state this service reads at startup.
    this.messageDeliveryCutover.set(
      config.capabilities.messageDelivery ? 1 : 0,
    );
    // Same polarity as delivery: the Processor owns the ping check once the
    // flag is on, and the legacy job resumes when it is flipped back. Created
    // eagerly (not lazily) so the cutover gauge is exported from the first
    // scrape, exactly like the delivery one.
    this.pingCheckCutover = new Gauge({
      name: "processor_capability_ping_check_cutover_status",
      help: "1 when the Processor owns the ping check, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.pingCheckCutover.set(config.capabilities.pingCheck ? 1 : 0);
    // Same polarity as delivery and ping check: the Processor owns cleanup once
    // the flag is on, and the legacy job resumes when it is flipped back.
    this.cleanupCutover ??= new Gauge({
      name: "processor_capability_cleanup_cutover_status",
      help: "1 when the Processor owns the retention cleanup, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.cleanupCutover.set(config.capabilities.cleanup ? 1 : 0);
    // Same polarity as delivery, ping check and cleanup: the Processor owns
    // Deye polling once the flag is on, and the legacy job resumes when it is
    // flipped back.
    this.deyePollingCutover ??= new Gauge({
      name: "processor_capability_deye_polling_cutover_status",
      help: "1 when the Processor owns Deye polling, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.deyePollingCutover.set(config.capabilities.deyePolling ? 1 : 0);
    // Station sync shares the Deye polling flag (#226): the Processor owns it
    // once the flag is on, and the legacy cron resumes when it is flipped back.
    this.stationSyncCutover ??= new Gauge({
      name: "processor_capability_station_sync_cutover_status",
      help: "1 when the Processor owns station sync, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.stationSyncCutover.set(config.capabilities.deyePolling ? 1 : 0);
    // The outage schedule fetch has its own flag (#226), separate from admin CRUD.
    this.outageScheduleFetchCutover ??= new Gauge({
      name: "processor_capability_outage_schedule_fetch_cutover_status",
      help: "1 when the Processor owns the outage schedule fetch, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.outageScheduleFetchCutover.set(
      config.capabilities.outageScheduleFetch ? 1 : 0,
    );
    if (config.shadowModeEnabled) {
      // A replica that is expected to compare but has not yet completed one is
      // only "not stale" for the first 15 minutes after it starts.
      this.markShadowComparisonTimestamp(Date.now() / 1000);
    }
    new Gauge({
      name: "service_version_info",
      help: "Service version information",
      labelNames: ["service", "version"],
      registers: [this.registry],
    })
      .labels({ service: "processing", version: config.version })
      .set(1);
  }

  observeBuildDuration(seconds: number): void {
    this.buildDuration.observe(seconds);
  }

  observePublishDuration(seconds: number): void {
    this.publishDuration.observe(seconds);
  }

  setSnapshotState(epoch: number, version: number, ageSeconds: number): void {
    this.epoch.set(epoch);
    this.version.set(version);
    this.ageSeconds.set(ageSeconds);
  }

  writeError(errorType: string): void {
    this.writeErrors.labels({ error_type: errorType }).inc();
  }

  refreshRequest(reason: string): void {
    this.refreshRequests.labels({ reason }).inc();
  }

  refreshCoalescedCount(): void {
    this.refreshCoalesced.inc();
  }

  /** Counts a received "data changed" notification by its declared reason. */
  refreshNotification(reason: string): void {
    this.refreshNotifications.labels({ reason }).inc();
  }

  refreshNotificationError(reason: string): void {
    this.refreshNotificationErrors.labels({ reason }).inc();
  }

  /**
   * Records the version that acknowledged a notification.
   *
   * The pair of gauges is what makes a silently broken subscription visible: a
   * subscription that receives nothing looks exactly like "no data changed"
   * unless the acknowledged version and its timestamp are exported.
   */
  setRefreshAcknowledgement(version: number, seconds: number): void {
    this.refreshAcknowledgedVersion ??= new Gauge({
      name: "processing_refresh_acknowledged_version",
      help: "Snapshot version that acknowledged the last refresh notification",
      registers: [this.registry],
    });
    this.refreshAcknowledgedAt ??= new Gauge({
      name: "processing_refresh_acknowledged_timestamp_seconds",
      help: "Unix timestamp of the last acknowledged refresh notification",
      registers: [this.registry],
    });
    this.refreshAcknowledgedVersion.set(version);
    this.refreshAcknowledgedAt.set(seconds);
  }

  setShadowParity(rate: number): void {
    this.shadowParity.set(rate);
    this.markShadowComparisonTimestamp(Date.now() / 1000);
  }

  /**
   * Records when the last comparison completed.
   *
   * The gauge is created on first write so that a deployment with shadow mode
   * off exports no series at all instead of an epoch-0 one.
   */
  private markShadowComparisonTimestamp(seconds: number): void {
    let gauge = this.shadowLastComparisonGauges.get(this.registry);
    if (!gauge) {
      gauge = new Gauge({
        name: "processing_shadow_last_comparison_timestamp_seconds",
        help: "Unix timestamp of the last completed shadow comparison, or of process start while shadow mode is enabled",
        registers: [this.registry],
      });
      this.shadowLastComparisonGauges.set(this.registry, gauge);
    }
    gauge.set(seconds);
  }

  /**
   * Publishes whether this instance currently holds the snapshot lease.
   *
   * The freshness alert needs it: only the lease holder is supposed to compare,
   * so a standby must not look like a stalled replica.
   */
  setShadowLeaseHeld(held: boolean): void {
    this.shadowLeaseHeld.set(held ? 1 : 0);
  }

  /** Publishes whether this instance currently holds the delivery lease. */
  setMessageDeliveryLeaseHeld(held: boolean): void {
    this.messageDeliveryLeaseHeld.set(held ? 1 : 0);
  }

  /** Publishes whether this instance currently holds the ping check lease. */
  setPingCheckLeaseHeld(held: boolean): void {
    this.pingCheckLeaseHeld.set(held ? 1 : 0);
  }

  /** Publishes whether this instance currently holds the cleanup lease. */
  setCleanupLeaseHeld(held: boolean): void {
    this.cleanupLeaseHeld ??= new Gauge({
      name: "processor_capability_cleanup_lease_held",
      help: "1 while this instance holds the cleanup lease, 0 otherwise",
      registers: [this.registry],
    });
    this.cleanupLeaseHeld.set(held ? 1 : 0);
  }

  /** Publishes whether this instance currently holds the Deye polling lease. */
  setDeyePollingLeaseHeld(held: boolean): void {
    this.deyePollingLeaseHeld ??= new Gauge({
      name: "processor_capability_deye_polling_lease_held",
      help: "1 while this instance holds the Deye polling lease, 0 otherwise",
      registers: [this.registry],
    });
    this.deyePollingLeaseHeld.set(held ? 1 : 0);
  }

  /** Publishes whether this instance currently holds the outage schedule lease. */
  setOutageScheduleFetchLeaseHeld(held: boolean): void {
    this.outageScheduleFetchLeaseHeld ??= new Gauge({
      name: "processor_capability_outage_schedule_fetch_lease_held",
      help: "1 while this instance holds the outage schedule fetch lease, 0 otherwise",
      registers: [this.registry],
    });
    this.outageScheduleFetchLeaseHeld.set(held ? 1 : 0);
  }

  /**
   * Marks the parity sample as stale without inventing a value.
   *
   * A skipped comparison leaves the previous parity in place, which would show
   * healthy parity from hours ago. The gauge is set to `NaN` — Prometheus
   * parses sample values with `strconv.ParseFloat`, which accepts `nan` in any
   * case, so the series keeps its identity but has no numeric value — and the
   * freshness timestamp is left alone. That keeps `0` meaning "0% parity", so a
   * future `parity < X` alert cannot fire on a skipped comparison, while
   * `time() - processing_shadow_last_comparison_timestamp_seconds` shows the
   * gap.
   *
   * The constructor seeds the same value, so "no sample yet" and "skipped" are
   * indistinguishable and `0` only ever means a real 0% parity.
   */
  markShadowParityStale(): void {
    this.shadowParity.set(Number.NaN);
  }

  setShadowSkew(seconds: number): void {
    this.shadowSkew.set(seconds);
  }

  shadowMismatch(section: string, field: string): void {
    this.shadowMismatches.labels({ section, field }).inc();
  }

  shadowComparison(
    result:
      | "match"
      | "mismatch"
      | "no-baseline"
      | "invalid-baseline"
      | "read-error"
      | "stale-baseline",
  ): void {
    this.shadowComparisons.labels({ result }).inc();
  }

  leaseAcquisition(scope: string = "Snapshot"): void {
    this.leaseAcquired.labels({ lease: scope }).inc();
  }

  leaseLoss(scope: string = "Snapshot"): void {
    this.leaseLost.labels({ lease: scope }).inc();
  }

  jobExecution(job: string, result: string, seconds: number): void {
    this.jobExecutions.labels({ job_name: job, result }).inc();
    this.jobDuration.labels({ job_name: job }).observe(seconds);
  }

  /** Records one message delivery attempt by outcome. */
  messageDelivery(result: "sent" | "failed" | "duplicate"): void {
    this.messageDeliveryTotal.labels({ result }).inc();
  }

  observeMessageDeliveryDuration(seconds: number): void {
    this.messageDeliveryDuration.observe(seconds);
  }

  observePingCheckDuration(seconds: number): void {
    this.pingCheckDuration ??= new Histogram({
      name: "processor_capability_ping_check_duration_seconds",
      help: "Time spent running one ext-device ping check tick",
      buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0],
      registers: [this.registry],
    });
    this.pingCheckDuration.observe(seconds);
  }

  pingCheckError(errorType: string): void {
    this.pingCheckErrors ??= new Counter({
      name: "processor_capability_ping_check_errors_total",
      help: "Ext-device ping check ticks that failed",
      labelNames: ["error_type"],
      registers: [this.registry],
    });
    this.pingCheckErrors.labels({ error_type: errorType }).inc();
  }

  pingCheckBroadcast(): void {
    this.pingCheckBroadcasts ??= new Counter({
      name: "processor_capability_ping_check_broadcasts_total",
      help: "ext_data_updated events published by the ping check",
      registers: [this.registry],
    });
    this.pingCheckBroadcasts.inc();
  }

  /** Records one shadow ping check comparison by outcome. */
  pingCheckShadow(
    result: "match" | "mismatch" | "no-baseline" | "read-error",
  ): void {
    this.pingCheckShadowTotal ??= new Counter({
      name: "processor_capability_ping_check_shadow_total",
      help: "Shadow ping check comparisons by outcome",
      labelNames: ["result"],
      registers: [this.registry],
    });
    this.pingCheckShadowTotal.labels({ result }).inc();
    // A comparable sample is one where at least one user had a stored baseline
    // to compare against. Exported as a gauge so an alert can tell "the shadow
    // has produced comparable samples recently" from "it never has": the
    // timestamp series alone is written for `no-baseline` ticks too, so it
    // cannot distinguish a working comparison from one that never had a
    // baseline to measure.
    this.pingCheckShadowComparable ??= new Gauge({
      name: "processor_capability_ping_check_shadow_comparable",
      help: "1 when the last shadow ping check compared at least one user against a stored baseline, 0 otherwise",
      registers: [this.registry],
    });
    this.pingCheckShadowComparable.set(
      result === "match" || result === "mismatch" ? 1 : 0,
    );
    this.pingCheckShadowLastGauge ??= new Gauge({
      name: "processor_capability_ping_check_shadow_last_timestamp_seconds",
      help: "Unix timestamp of the last completed shadow ping check comparison",
      registers: [this.registry],
    });
    this.pingCheckShadowLastGauge.set(Date.now() / 1000);
  }

  /** Counts users whose derived state disagreed with the legacy row. */
  pingCheckShadowMismatch(): void {
    this.pingCheckShadowMismatches ??= new Counter({
      name: "processor_capability_ping_check_shadow_mismatches_total",
      help: "Users whose derived grid state disagreed with the legacy ExtData row",
      registers: [this.registry],
    });
    this.pingCheckShadowMismatches.inc();
  }

  /** Cleanup capability series, created on first write. */
  private cleanupDurationHistogram: Histogram<string> | null = null;
  private cleanupDeletedCounter: Counter<string> | null = null;
  private cleanupErrorsCounter: Counter<string> | null = null;
  private cleanupCutover: Gauge<string> | null = null;
  /** Deye polling capability series, created on first write. */
  private deyePollingDuration: Histogram<string> | null = null;
  private deyePollingErrors: Counter<string> | null = null;
  private deyePollingCutover: Gauge<string> | null = null;
  /** Station sync capability series (#226), created on first write. */
  private stationSyncDuration: Histogram<string> | null = null;
  private stationSyncErrors: Counter<string> | null = null;
  private stationSyncCutover: Gauge<string> | null = null;
  private stationSyncStationsCounter: Counter<string> | null = null;
  /** Outage schedule fetch capability series (#226), created on first write. */
  private outageScheduleFetchDuration: Histogram<string> | null = null;
  private outageScheduleFetchErrors: Counter<string> | null = null;
  private outageScheduleFetchCutover: Gauge<string> | null = null;
  private outageScheduleFetchRuns: Counter<string> | null = null;

  /** Observes the duration of one cleanup tick. */
  cleanupDuration(seconds: number): void {
    this.cleanupDurationHistogram ??= new Histogram({
      name: "processor_capability_cleanup_duration_seconds",
      help: "Time spent running one retention cleanup tick",
      buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0],
      registers: [this.registry],
    });
    this.cleanupDurationHistogram.observe(seconds);
  }

  /** Counts documents deleted by one cleanup tick, by collection. */
  cleanupDeleted(collection: string, deleted: number): void {
    this.cleanupDeletedCounter ??= new Counter({
      name: "processor_capability_cleanup_deleted_total",
      help: "Documents deleted by the retention cleanup, by collection",
      labelNames: ["collection"],
      registers: [this.registry],
    });
    this.cleanupDeletedCounter.labels({ collection }).inc(deleted);
  }

  /** Counts cleanup ticks that failed. */
  cleanupError(errorType: string): void {
    this.cleanupErrorsCounter ??= new Counter({
      name: "processor_capability_cleanup_errors_total",
      help: "Retention cleanup ticks that failed",
      labelNames: ["error_type"],
      registers: [this.registry],
    });
    this.cleanupErrorsCounter.labels({ error_type: errorType }).inc();
  }

  /** Publishes whether the Processor owns cleanup (1) or the legacy job does (0). */
  setCleanupCutover(owned: boolean): void {
    this.cleanupCutover ??= new Gauge({
      name: "processor_capability_cleanup_cutover_status",
      help: "1 when the Processor owns the retention cleanup, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.cleanupCutover.set(owned ? 1 : 0);
  }

  /** Observes the duration of one Deye polling tick. */
  observeDeyePollingDuration(seconds: number): void {
    this.deyePollingDuration ??= new Histogram({
      name: "processor_capability_deye_polling_duration_seconds",
      help: "Time spent running one Deye polling tick",
      buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0, 60.0],
      registers: [this.registry],
    });
    this.deyePollingDuration.observe(seconds);
  }

  /** Counts Deye polling ticks that failed. */
  deyePollingError(errorType: string): void {
    this.deyePollingErrors ??= new Counter({
      name: "processor_capability_deye_polling_errors_total",
      help: "Deye polling ticks that failed",
      labelNames: ["error_type"],
      registers: [this.registry],
    });
    this.deyePollingErrors.labels({ error_type: errorType }).inc();
  }

  /** Publishes whether the Processor owns Deye polling (1) or the legacy job does (0). */
  setDeyePollingCutover(owned: boolean): void {
    this.deyePollingCutover ??= new Gauge({
      name: "processor_capability_deye_polling_cutover_status",
      help: "1 when the Processor owns Deye polling, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.deyePollingCutover.set(owned ? 1 : 0);
  }

  /** Observes the duration of one station sync run. */
  observeStationSyncDuration(seconds: number): void {
    this.stationSyncDuration ??= new Histogram({
      name: "processor_capability_station_sync_duration_seconds",
      help: "Time spent running one station sync",
      buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0, 60.0],
      registers: [this.registry],
    });
    this.stationSyncDuration.observe(seconds);
  }

  /** Counts station sync runs that failed. */
  stationSyncError(errorType: string): void {
    this.stationSyncErrors ??= new Counter({
      name: "processor_capability_station_sync_errors_total",
      help: "Station sync runs that failed",
      labelNames: ["error_type"],
      registers: [this.registry],
    });
    this.stationSyncErrors.labels({ error_type: errorType }).inc();
  }

  /** Publishes whether the Processor owns station sync (1) or the legacy job does (0). */
  setStationSyncCutover(owned: boolean): void {
    this.stationSyncCutover ??= new Gauge({
      name: "processor_capability_station_sync_cutover_status",
      help: "1 when the Processor owns station sync, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.stationSyncCutover.set(owned ? 1 : 0);
  }

  /** Counts stations written by one sync run, by outcome. */
  stationSyncStations(
    result: "inserted" | "updated" | "failed",
    count: number,
  ): void {
    this.stationSyncStationsCounter ??= new Counter({
      name: "processor_capability_station_sync_stations_total",
      help: "Stations written by station sync, by outcome",
      labelNames: ["result"],
      registers: [this.registry],
    });
    this.stationSyncStationsCounter.labels({ result }).inc(count);
  }

  /** Observes the duration of one outage schedule fetch tick. */
  observeOutageScheduleFetchDuration(seconds: number): void {
    this.outageScheduleFetchDuration ??= new Histogram({
      name: "processor_capability_outage_schedule_fetch_duration_seconds",
      help: "Time spent running one outage schedule fetch tick",
      buckets: [0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0],
      registers: [this.registry],
    });
    this.outageScheduleFetchDuration.observe(seconds);
  }

  /** Counts outage schedule fetch ticks that failed. */
  outageScheduleFetchError(errorType: string): void {
    this.outageScheduleFetchErrors ??= new Counter({
      name: "processor_capability_outage_schedule_fetch_errors_total",
      help: "Outage schedule fetch ticks that failed",
      labelNames: ["error_type"],
      registers: [this.registry],
    });
    this.outageScheduleFetchErrors.labels({ error_type: errorType }).inc();
  }

  /** Publishes whether the Processor owns the outage schedule fetch (1) or the legacy job does (0). */
  setOutageScheduleFetchCutover(owned: boolean): void {
    this.outageScheduleFetchCutover ??= new Gauge({
      name: "processor_capability_outage_schedule_fetch_cutover_status",
      help: "1 when the Processor owns the outage schedule fetch, 0 while the legacy job does",
      registers: [this.registry],
    });
    this.outageScheduleFetchCutover.set(owned ? 1 : 0);
  }

  /** Counts outage schedule fetch ticks by outcome. */
  outageScheduleFetchRun(
    result: "updated" | "disabled" | "unconfigured" | "unavailable" | "failed",
  ): void {
    this.outageScheduleFetchRuns ??= new Counter({
      name: "processor_capability_outage_schedule_fetch_runs_total",
      help: "Outage schedule fetch ticks by outcome",
      labelNames: ["result"],
      registers: [this.registry],
    });
    this.outageScheduleFetchRuns.labels({ result }).inc();
  }
}
