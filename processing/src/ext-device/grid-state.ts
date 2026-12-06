/**
 * Derives the assumed grid state from the ext-device pings.
 *
 * Ported from `ExtDeviceService._update_grid_state` and `check_pings` in
 * `back-end/app/services/ext_device/service.py`. The rules are deliberately
 * reproduced exactly, including the ones that look surprising, because the
 * Processor only takes ownership once its writes match the legacy ones: a
 * "fixed" comparison would show up as a shadow mismatch and block the cutover.
 */

/** Any device of the user reporting inside this window means grid-on. */
export const ACTIVE_WINDOW_SECONDS = 120;

/** A device as the ping check sees it. */
export interface PingDevice {
  macAddress: string;
  /**
   * Last report time, already normalised to UTC.
   *
   * `null` models the legacy `device.updated_at` being `None`, which the Python
   * code does not guard against: the subtraction raises and the whole tick
   * fails. Callers pass `null` through so that behaviour is preserved rather
   * than silently turning an unreportable device into an offline one.
   */
  updatedAt: Date | null;
  /** Owner id, or `null` when the device has no user. */
  userId: string | null;
}

/** Last observation the derived state is compared against. */
export interface LastGridState {
  gridState: boolean;
}

/**
 * What the check decided for one user, before anything is written.
 *
 * `previous` is the row the decision was derived from. Carrying it means the
 * shadow comparison reuses the tick's own read instead of re-querying `ExtData`
 * for the same user, which halves the shadow tick's read load.
 */
export interface GridStateDecision {
  userId: string;
  active: boolean;
  /** True only when the derived state differs from the last stored one. */
  changed: boolean;
  /** The stored state this decision was derived from, when there was one. */
  previous: LastGridState | null;
}

/** Side effects the legacy service performs, injected so the tick is testable. */
export interface GridStateWriter {
  getLastGridState(userId: string): Promise<LastGridState | null>;
  addGridState(userId: string, gridState: boolean, now: Date): Promise<void>;
  broadcastGridStateChanged(): Promise<void>;
}

/**
 * Normalises a naive `updated_at` to UTC.
 *
 * A BSON date is always UTC on the wire, so this is a no-op for anything read
 * from MongoDB. It exists because the Python model can hold a naive value, and
 * both sides have to agree on the interpretation when one does.
 */
export function normaliseUpdatedAt(updatedAt: Date): Date {
  return new Date(updatedAt.getTime());
}

/**
 * Groups devices by owner, dropping the ones without a user.
 *
 * The warnings are returned rather than logged so the caller owns the logger.
 */
export function groupDevicesByUser(devices: readonly PingDevice[]): {
  grouped: Map<string, PingDevice[]>;
  warnings: string[];
} {
  const grouped = new Map<string, PingDevice[]>();
  const warnings: string[] = [];
  for (const device of devices) {
    if (device.userId === null) {
      warnings.push(`Device ${device.macAddress} has no user`);
      continue;
    }
    const existing = grouped.get(device.userId);
    if (existing) existing.push(device);
    else grouped.set(device.userId, [device]);
  }
  return { grouped, warnings };
}

/** True when any device of the user reported inside the active window. */
export function deriveActive(
  devices: readonly PingDevice[],
  now: Date,
): boolean {
  return devices.some(
    (device) =>
      (now.getTime() - normaliseUpdatedAt(device.updatedAt as Date).getTime()) /
        1000 <
      ACTIVE_WINDOW_SECONDS,
  );
}

/**
 * Port of `ExtDeviceService.check_pings`.
 *
 * Writes a new observation and broadcasts `ext_data_updated` only when the
 * state actually changes, exactly as the legacy `_update_grid_state` does.
 */
export async function checkPings(
  devices: readonly PingDevice[],
  writer: GridStateWriter,
  now: Date = new Date(),
  log: (message: string) => void = () => undefined,
): Promise<GridStateDecision[]> {
  const { grouped, warnings } = groupDevicesByUser(devices);
  for (const warning of warnings) log(warning);

  const decisions: GridStateDecision[] = [];
  for (const [userId, userDevices] of grouped) {
    const active = deriveActive(userDevices, now);
    const previous = await writer.getLastGridState(userId);
    const changed = await updateGridState(
      userId,
      active,
      now,
      writer,
      previous,
    );
    decisions.push({ userId, active, changed, previous });
  }
  return decisions;
}

/**
 * Port of `ExtDeviceService._update_grid_state`.
 *
 * Returns whether the state changed; the write and the broadcast happen only in
 * that case, so a steady grid produces neither rows nor events.
 *
 * `previous` is the row the caller already read, passed in so the shadow path
 * does not read `ExtData` twice for the same user. `checkPings` always supplies
 * it; the parameter is optional so the function stays callable on its own.
 */
export async function updateGridState(
  userId: string,
  active: boolean,
  now: Date,
  writer: GridStateWriter,
  previous?: LastGridState | null,
): Promise<boolean> {
  const last =
    previous === undefined ? await writer.getLastGridState(userId) : previous;
  if (active) {
    if (last === null || last.gridState === false) {
      await writer.addGridState(userId, true, now);
      await writer.broadcastGridStateChanged();
      return true;
    }
    return false;
  }
  if (last !== null && last.gridState === true) {
    await writer.addGridState(userId, false, now);
    await writer.broadcastGridStateChanged();
    return true;
  }
  return false;
}
