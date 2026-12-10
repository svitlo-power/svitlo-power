import { Inject, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { RedisClientType } from "redis";
import {
  LEASE_RENEW_INTERVAL_SECONDS,
  LEASE_TTL_SECONDS,
  LUA_LEASE_RELEASE_SCRIPT,
  LUA_LEASE_RENEW_SCRIPT,
} from "../shared.js";
import { REDIS_WRITER } from "../tokens.js";
import { MetricsService } from "../metrics/metrics.service.js";

export interface LeaseOptions {
  key: string;
  instanceId: string;
  ttlSeconds?: number;
  renewIntervalSeconds?: number;
  /**
   * Namespace this lease fences, used for log lines and the held gauge.
   *
   * Defaults to a value derived from `key` for the snapshot/shadow leases, so
   * an independent fence such as the message delivery one has to name itself
   * rather than being logged as a snapshot lease.
   */
  label?: string;
  onAcquired?: () => void;
  onLost?: () => void;
}

/**
 * Redis-backed single-writer lease.
 *
 * `@nestjs/schedule` runs in-process, so every replica would otherwise perform
 * singleton work concurrently. Only the lease holder may perform the fenced
 * work.
 *
 * One instance fences exactly one key, so independent singleton jobs get
 * independent fences: the snapshot lease is the shadow key before the cutover
 * and the production key after it, while the message delivery tick holds its
 * own key and never blocks a snapshot build.
 */
@Injectable()
export class ProcessingLease implements OnModuleDestroy {
  private readonly logger = new Logger(ProcessingLease.name);
  private token: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  /**
   * True while the current token is renewed on behalf of a caller that will
   * `stopRenewing()` when its unit of work ends, rather than for the process
   * lifetime. Set by {@link startScoped}, cleared by {@link stopRenewing}.
   */
  private renewsForCaller = false;
  private readonly acquiredListeners: Array<() => void> = [];

  constructor(
    @Inject(REDIS_WRITER) private readonly redis: RedisClientType,
    private readonly options: LeaseOptions,
    private readonly metrics: MetricsService,
  ) {}

  /** Prefix for log lines, naming the namespace this lease fences. */
  private get label(): string {
    if (this.options.label) return this.options.label;
    return this.options.key.startsWith("shadow:") ? "Shadow" : "Snapshot";
  }

  /** Which singleton job this lease fences, for the metrics it reports. */
  private get scope(): string {
    return this.options.label ?? "Snapshot";
  }

  /** Publishes the held gauge for this lease's own series. */
  private setHeld(held: boolean): void {
    if (this.scope === "MessageDelivery") {
      this.metrics.setMessageDeliveryLeaseHeld(held);
      return;
    }
    if (this.scope === "PingCheck") {
      this.metrics.setPingCheckLeaseHeld(held);
      return;
    }
    if (this.scope === "Cleanup") {
      this.metrics.setCleanupLeaseHeld(held);
      return;
    }
    if (this.scope === "DeyePolling") {
      this.metrics.setDeyePollingLeaseHeld(held);
      return;
    }
    if (this.scope === "OutageSchedule") {
      this.metrics.setOutageScheduleFetchLeaseHeld(held);
      return;
    }
    this.metrics.setShadowLeaseHeld(held);
  }

  get isHolder(): boolean {
    return this.token !== null;
  }

  get leaseToken(): string | null {
    return this.token;
  }

  /**
   * Registers a callback that runs after every successful acquisition,
   * including re-acquisitions after losing the lease.
   */
  onAcquired(listener: () => void): void {
    this.acquiredListeners.push(listener);
  }

  /** One-shot acquisition attempt, used at startup and after losing the lease. */
  async acquire(): Promise<boolean> {
    if (this.stopped || this.token !== null) return this.token !== null;
    const ttl = this.options.ttlSeconds ?? LEASE_TTL_SECONDS;
    const result = await this.redis.set(
      this.options.key,
      this.options.instanceId,
      {
        EX: ttl,
        NX: true,
      },
    );
    if (result !== "OK") {
      this.logger.warn(`${this.label} lease is held by another instance`);
      return false;
    }
    this.token = this.options.instanceId;
    this.logger.log(`${this.label} lease acquired: ${this.token}`);
    this.setHeld(true);
    this.options.onAcquired?.();
    for (const listener of this.acquiredListeners) listener();
    // Renewal is deliberately NOT armed here. Every fenced unit of work
    // (polling tick, station sync, on-demand sync) calls `startScoped()` for
    // its own duration and `stopRenewing()` when it ends, which drops the
    // token so the next tick — on any replica — can acquire. Arming a
    // process-lifetime renewal here would pin the lease to this instance
    // forever and starve every other consumer of the same fence.
    return true;
  }

  /**
   * Starts the renewal loop. Renewal failures release the lease locally so the
   * next scheduler tick can attempt reacquisition.
   */
  start(): void {
    if (this.timer || this.stopped) return;
    const interval =
      (this.options.renewIntervalSeconds ?? LEASE_RENEW_INTERVAL_SECONDS) *
      1000;
    this.timer = setInterval(() => void this.renew(), interval);
    this.timer.unref?.();
  }

  /**
   * Renews the lease for the duration of one unit of work.
   *
   * A tick that may run longer than the lease TTL calls this and then
   * `stopRenewing()` when the work ends. The difference from the
   * process-lifetime renewal `acquire()` arms is the exit: a scoped renewal is
   * dropped together with the token when the tick finishes, so an idle replica
   * does not keep renewing a lease it is not using.
   */
  startScoped(): void {
    this.renewsForCaller = true;
    this.start();
  }

  /**
   * Stops the renewal loop, releasing the lease when it was scoped to a unit of
   * work.
   *
   * A caller that renewed for the duration of one unit of work (the delivery or
   * ping tick) calls this when that work ends: the token is dropped and the
   * lease is left to expire on its own TTL, so an idle instance does not keep
   * it alive. A process-lifetime holder (the snapshot producer) keeps its token
   * and its renewal loop until `release()`.
   */
  stopRenewing(): void {
    this.stopRenewingTimer();
    if (this.renewsForCaller) {
      this.renewsForCaller = false;
      this.token = null;
      this.setHeld(false);
    }
  }

  async renew(): Promise<boolean> {
    if (this.token === null) return false;
    const ttl = this.options.ttlSeconds ?? LEASE_TTL_SECONDS;
    try {
      const result = await this.redis.eval(LUA_LEASE_RENEW_SCRIPT, {
        keys: [this.options.key],
        arguments: [this.token, String(ttl)],
      });
      if (Number(result) === 1) return true;
    } catch (error) {
      // Drop the token: after a Redis outage this instance no longer knows
      // whether it still holds the lease, and the Lua fence would reject the
      // next write anyway. Reporting `lease_held` here would be a lie.
      this.logger.warn(
        `${this.label} lease renewal failed, dropping the lease: ${(error as Error).message}`,
      );
      this.lose();
      return false;
    }
    this.lose();
    return false;
  }

  async release(): Promise<void> {
    this.stopRenewingTimer();
    this.renewsForCaller = false;
    const token = this.token;
    this.token = null;
    // Reported here rather than through `onLost`: a graceful release is not a
    // lost lease, and the gauge must not keep claiming otherwise.
    this.setHeld(false);
    if (token === null) return;
    try {
      await this.redis.eval(LUA_LEASE_RELEASE_SCRIPT, {
        keys: [this.options.key],
        arguments: [token],
      });
      this.logger.log(`${this.label} lease released`);
    } catch (error) {
      this.logger.warn(
        `${this.label} lease release failed: ${(error as Error).message}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    await this.release();
  }

  private lose(): void {
    if (this.token === null) return;
    this.logger.warn(`${this.label} lease lost`);
    this.token = null;
    this.renewsForCaller = false;
    this.setHeld(false);
    this.options.onLost?.();
  }

  private stopRenewingTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
