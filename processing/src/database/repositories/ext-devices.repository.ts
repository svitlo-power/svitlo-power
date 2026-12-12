import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  ExtDeviceDocument,
  ExtDeviceSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import {
  documentId,
  LeanDocument,
  resolveLinkId,
  toObjectId,
} from "./repository.utils.js";

/** `ExtDevice` view with its owner `Link` resolved. */
export interface ExtDeviceRecord {
  id: string;
  macAddress: string;
  fwVersion: string;
  fsVersion: string;
  uptime: number;
  /**
   * Last report time, or `null` when the document has none.
   *
   * The Python model allows `updated_at` to be `None` and `check_pings` does
   * not guard against it, so the port keeps the value rather than inventing a
   * timestamp that would silently mark the device offline.
   */
  updatedAt: Date | null;
  userId: string | null;
}

/**
 * Access to `ext_device` (singular collection name, as the Python model
 * declares).
 *
 * Mirrors `ExtDeviceRepository` from `back-end/app/repositories/implementations/
 * ext_device.py`. The list route is **not paginated**.
 */
@Injectable()
export class ExtDevicesRepository {
  constructor(
    @InjectModel("ExtDevice")
    private readonly model: Model<ExtDeviceDocument>,
  ) {}

  /** Looks a device up by MAC address, or `null`. */
  async getExtDevice(macAddress: string): Promise<ExtDeviceRecord | null> {
    const document = await this.model
      .findOne({ mac_address: macAddress })
      .lean<LeanDocument<ExtDeviceSchemaClass> | null>()
      .exec();
    return document === null ? null : toExtDeviceRecord(document);
  }

  async addDevice(device: Omit<ExtDeviceSchemaClass, "_id">): Promise<string> {
    const created = await this.model.create(device);
    return documentId(created.toObject() as LeanDocument<ExtDeviceSchemaClass>);
  }

  async updateDevice(
    device: Partial<ExtDeviceSchemaClass> & { _id: unknown },
  ): Promise<string> {
    const { _id, ...rest } = device;
    await this.model.updateOne({ _id: toObjectId(_id) }, { $set: rest });
    return String(_id);
  }

  async getAllDevices(): Promise<ExtDeviceRecord[]> {
    const documents = await this.model
      .find()
      .lean<LeanDocument<ExtDeviceSchemaClass>[]>()
      .exec();
    return documents.map(toExtDeviceRecord);
  }

  /** One device by Mongo `_id`, or null when absent. */
  async getDeviceById(deviceId: string): Promise<ExtDeviceRecord | null> {
    if (!isObjectId(deviceId)) return null;
    const document = await this.model
      .findById(deviceId)
      .lean<LeanDocument<ExtDeviceSchemaClass> | null>()
      .exec();
    return document === null ? null : toExtDeviceRecord(document);
  }
}

function toExtDeviceRecord(
  document: LeanDocument<ExtDeviceSchemaClass>,
): ExtDeviceRecord {
  return {
    id: documentId(document),
    macAddress: document.mac_address,
    fwVersion: document.fw_version,
    fsVersion: document.fs_version,
    uptime: document.uptime,
    updatedAt: document.updated_at ?? null,
    userId: resolveLinkId(document.user),
  };
}
