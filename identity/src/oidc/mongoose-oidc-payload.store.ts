import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import type { AdapterPayload } from "oidc-provider";
import {
  OidcPayloadDocument,
  OidcPayloadSchemaClass,
} from "../database/schemas/oidc-payload.schema.js";
import type { OidcPayloadStore } from "./mongo-oidc.adapter.js";

/**
 * Mongoose-backed implementation of {@link OidcPayloadStore}.
 * Uses the `oidc_payloads` collection in `svitlo_power_identity`.
 */
@Injectable()
export class MongooseOidcPayloadStore implements OidcPayloadStore {
  constructor(
    @InjectModel(OidcPayloadSchemaClass.name)
    private readonly model: Model<OidcPayloadDocument>,
  ) {}

  async upsert(
    kind: string,
    id: string,
    payload: AdapterPayload,
    expiresAt: Date | null,
  ): Promise<void> {
    await this.model
      .updateOne(
        { kind, id },
        {
          $set: {
            kind,
            id,
            payload,
            grantId:
              typeof payload.grantId === "string" ? payload.grantId : null,
            userCode:
              typeof payload.userCode === "string" ? payload.userCode : null,
            uid: typeof payload.uid === "string" ? payload.uid : null,
            expiresAt,
          },
        },
        { upsert: true },
      )
      .exec();
  }

  async find(kind: string, id: string): Promise<AdapterPayload | undefined> {
    const doc = await this.model
      .findOne({ kind, id })
      .lean<OidcPayloadSchemaClass | null>()
      .exec();
    return unwrap(doc);
  }

  async findByUserCode(
    kind: string,
    userCode: string,
  ): Promise<AdapterPayload | undefined> {
    const doc = await this.model
      .findOne({ kind, userCode })
      .lean<OidcPayloadSchemaClass | null>()
      .exec();
    return unwrap(doc);
  }

  async findByUid(
    kind: string,
    uid: string,
  ): Promise<AdapterPayload | undefined> {
    const doc = await this.model
      .findOne({ kind, uid })
      .lean<OidcPayloadSchemaClass | null>()
      .exec();
    return unwrap(doc);
  }

  async consume(kind: string, id: string): Promise<void> {
    await this.model
      .updateOne(
        { kind, id },
        { $set: { "payload.consumed": Math.floor(Date.now() / 1000) } },
      )
      .exec();
  }

  async destroy(kind: string, id: string): Promise<void> {
    await this.model.deleteOne({ kind, id }).exec();
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.model.deleteMany({ grantId }).exec();
  }
}

function unwrap(
  doc: OidcPayloadSchemaClass | null,
): AdapterPayload | undefined {
  if (!doc) return undefined;
  if (doc.expiresAt && doc.expiresAt.getTime() <= Date.now()) {
    return undefined;
  }
  return doc.payload as AdapterPayload;
}
