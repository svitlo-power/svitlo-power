import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Deye cloud connection (`station_connections` collection).
 *
 * `app_secret` and `password` are Fernet-encrypted with a key derived from the
 * application `SECRET_KEY`. Use `SecretCipher` to decrypt them; a key mismatch
 * raises rather than yielding `null`.
 */
@Schema({ collection: "station_connections", versionKey: false, strict: false })
export class StationConnectionSchemaClass {
  name!: string;
  base_url!: string;
  app_id!: string;
  /** Fernet ciphertext, never plaintext. */
  app_secret!: string;
  email!: string;
  /** Fernet ciphertext, never plaintext. */
  password!: string;
  sync_stations_on_poll!: boolean;
}

export const StationConnectionSchema = SchemaFactory.createForClass(
  StationConnectionSchemaClass,
);

export type StationConnectionDocument =
  HydratedDocument<StationConnectionSchemaClass>;
