import { ObjectId } from "../../schemas";
import { BaseState } from "./base";

export enum ChargeSource {
  NONE = "None",
  GRID = "Grid",
  GENERATOR = "Generator",
  SOLAR = "Solar",
  RECUPERATION = "Recuperation"
};

export type BuildingSummaryItem = {
  id: ObjectId;
  batteryPercent?: number;
  /** @deprecated Use `batteryChargeTimeSeconds`. */
  batteryChargeTime?: string;
  /** @deprecated Use `batteryDischargeTimeSeconds`. */
  batteryDischargeTime?: string;
  /** @deprecated Use `consumptionPowerWatts`. */
  consumptionPower: number;
  isGridAvailable: boolean;
  gridAvailabilityPct?: number;
  hasMixedReporterStates?: boolean;
  isDischarging: boolean;
  isCharging: boolean;
  isOffline: boolean;
  chargeSource: ChargeSource;
  /** @deprecated Use `chargePowerWatts`. */
  chargePower?: number;
  /** Average consumption over the estimate window, in watts. */
  consumptionPowerWatts?: number | null;
  /** Charging power, in watts. */
  chargePowerWatts?: number | null;
  /** Estimated seconds until the battery reaches the discharge target SOC. */
  batteryDischargeTimeSeconds?: number | null;
  /** Estimated seconds until the battery reaches the charge target SOC. */
  batteryChargeTimeSeconds?: number | null;
};

export type BuildingsSummaryState = BaseState & {
  items: Array<BuildingSummaryItem>;
};
