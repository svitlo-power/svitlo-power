import type { Adapter, AdapterPayload } from "oidc-provider";

/**
 * Storage contract used by {@link createMongoOidcAdapter}.
 * Backed by the `oidc_payloads` Mongoose collection in production and by an
 * in-memory map in fast unit/integration tests.
 */
export interface OidcPayloadStore {
  upsert(
    model: string,
    id: string,
    payload: AdapterPayload,
    expiresAt: Date | null,
  ): Promise<void>;
  find(model: string, id: string): Promise<AdapterPayload | undefined>;
  findByUserCode(
    model: string,
    userCode: string,
  ): Promise<AdapterPayload | undefined>;
  findByUid(model: string, uid: string): Promise<AdapterPayload | undefined>;
  consume(model: string, id: string): Promise<void>;
  destroy(model: string, id: string): Promise<void>;
  revokeByGrantId(grantId: string): Promise<void>;
}

/**
 * Creates an `oidc-provider` Adapter constructor bound to the given store.
 */
export function createMongoOidcAdapter(
  store: OidcPayloadStore,
): new (name: string) => Adapter {
  return class MongoOidcAdapter implements Adapter {
    constructor(private readonly name: string) {}

    async upsert(
      id: string,
      payload: AdapterPayload,
      expiresIn: number,
    ): Promise<void> {
      const expiresAt =
        typeof expiresIn === "number" && expiresIn > 0
          ? new Date(Date.now() + expiresIn * 1000)
          : null;
      await store.upsert(this.name, id, payload, expiresAt);
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      return store.find(this.name, id);
    }

    async findByUserCode(
      userCode: string,
    ): Promise<AdapterPayload | undefined> {
      return store.findByUserCode(this.name, userCode);
    }

    async findByUid(uid: string): Promise<AdapterPayload | undefined> {
      return store.findByUid(this.name, uid);
    }

    async consume(id: string): Promise<void> {
      await store.consume(this.name, id);
    }

    async destroy(id: string): Promise<void> {
      await store.destroy(this.name, id);
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      await store.revokeByGrantId(grantId);
    }
  };
}
