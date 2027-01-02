import { Injectable, Logger } from "@nestjs/common";
import type { DeyeClient } from "@svitlo-power/shared-typescript";
import type { ClientConfig } from "../clients/client-config.js";
import { ExtDataClient } from "../reporting/ext-data.client.js";
import { StateStoreService } from "../state/state-store.service.js";
import { isGridStateChanged, normalizeStationData } from "./station-data.js";

/**
 * One poll tick for one client, ported from `ClientWorker.poll_and_sync`:
 *
 * - read the last successfully reported state;
 * - poll Deye and derive `grid_state`;
 * - post only on change (first observation always posts);
 * - persist state only after a successful POST.
 *
 * Deye failures, a missing grid_state and failed POSTs are logged and skipped
 * — they never throw out of the tick and never advance the saved state.
 */
@Injectable()
export class ClientPollingService {
  private readonly logger = new Logger(ClientPollingService.name);

  constructor(
    private readonly stateStore: StateStoreService,
    private readonly extData: ExtDataClient,
  ) {}

  async pollAndSync(client: ClientConfig, deye: DeyeClient): Promise<void> {
    const prev = this.stateStore.load(client.clientId);
    const raw = await deye.getStationData(client.stationId);
    this.logger.log(`DEYE raw for ${client.clientId}: ${JSON.stringify(raw)}`);

    if (!raw || raw.success === false) {
      this.logger.warn(`Deye data unavailable for ${client.clientId}`);
      return;
    }

    const current = normalizeStationData(client, raw);
    const gridState = current.grid_state;
    if (gridState === null) {
      this.logger.warn(`Grid state missing for ${client.clientId}`);
      return;
    }

    if (!isGridStateChanged(prev, current)) {
      this.logger.log(`Grid state unchanged for ${client.clientId}`);
      return;
    }

    this.logger.log(
      `Grid state changed for ${client.clientId}: ${gridState ? "ON" : "OFF"}`,
    );

    const sent = await this.extData.send(client, {
      grid_power: { state: Boolean(gridState) },
    });
    if (sent) {
      this.stateStore.save(client.clientId, current);
    }
  }
}
