const SAMPLE_SIZE = 1000;
const NAMESPACE = "6ba7b8119dad11d180b400c04fd430c8";
const USER_INDEXES = [
  [{ name: 1 }, { unique: true, name: "uniq_name" }],
  [{ sub: 1 }, { unique: true, name: "uniq_sub" }],
  [
    { api_key: 1 },
    {
      unique: true,
      name: "uniq_api_key",
      partialFilterExpression: { api_key: { $type: "string" } },
    },
  ],
  [
    { password_reset_token: 1 },
    { sparse: true, name: "idx_password_reset_token" },
  ],
];
const LOGIN_HISTORY_INDEX = [
  { user_id: 1, login_time: -1 },
  { name: "idx_user_login_time_desc" },
];

function canonicalize(value) {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    if (typeof value.toHexString === "function") {
      return { $oid: value.toHexString() };
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function idKey(value) {
  return canonicalJson(value);
}

function deterministicSubject(id) {
  const namespace = hexToBytes(NAMESPACE);
  const name = new TextEncoder().encode(idKey(id));
  const input = new Uint8Array(namespace.length + name.length);
  input.set(namespace);
  input.set(name, namespace.length);
  const digest = sha1(input);
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = bytesToHex(digest.slice(0, 16));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function hexToBytes(hex) {
  return Uint8Array.from(hex.match(/.{2}/g), (byte) =>
    Number.parseInt(byte, 16),
  );
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function sha1(bytes) {
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const view = new DataView(message.buffer);
  view.setUint32(paddedLength - 4, bitLength, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const words = new Uint32Array(80);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      words[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      words[i] = rotateLeft(
        words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16],
        1,
      );
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotateLeft(a, 5) + f + e + k + words[i]) >>> 0;
      e = d;
      d = c;
      c = rotateLeft(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const digest = new Uint8Array(20);
  const digestView = new DataView(digest.buffer);
  [h0, h1, h2, h3, h4].forEach((word, index) =>
    digestView.setUint32(index * 4, word, false),
  );
  return digest;
}

function rotateLeft(value, amount) {
  return (value << amount) | (value >>> (32 - amount));
}

function checksum(documents, mode, fields) {
  const selected =
    mode === "sample" ? documents.slice(0, SAMPLE_SIZE) : documents;
  const payload = selected
    .map((document) => {
      const result = {};
      for (const field of fields) {
        if (field in document) result[field] = document[field];
      }
      return canonicalJson(result);
    })
    .join("\n");
  return hexDigest(payload);
}

function hexDigest(value) {
  return bytesToHex(sha1(new TextEncoder().encode(value)));
}

function addUnique(set, value, counts, key) {
  if (set.has(value)) counts[key] += 1;
  else set.add(value);
}

function inspectUsers(documents, source, anomalies) {
  const names = new Set();
  const subs = new Set();
  const apiKeys = new Set();
  const duplicateKeys = { name: 0, sub: 0, api_key: 0 };
  const passwordHashes = { bcrypt: 0, argon2id: 0, unsupported: 0 };
  for (const user of documents) {
    const id = idKey(user._id);
    if (typeof user.name !== "string" || user.name.length === 0) {
      anomalies.push(`${source} user ${id} has no valid name`);
    } else {
      addUnique(names, user.name, duplicateKeys, "name");
    }
    if (typeof user.sub === "string") {
      addUnique(subs, user.sub, duplicateKeys, "sub");
    }
    if (typeof user.api_key === "string") {
      addUnique(apiKeys, user.api_key, duplicateKeys, "api_key");
    }
    if (user.password !== undefined && user.password !== null) {
      if (typeof user.password !== "string") {
        anomalies.push(`${source} user ${id} has an invalid password hash`);
      } else if (/^\$2[aby]\$/.test(user.password)) {
        passwordHashes.bcrypt += 1;
      } else if (user.password.startsWith("$argon2id$")) {
        passwordHashes.argon2id += 1;
      } else if (source === "Source") {
        passwordHashes.unsupported += 1;
        anomalies.push(`${source} user ${id} has an unsupported password hash`);
      }
    }
  }
  return { duplicateKeys, passwordHashes };
}

function mergeUser(source, current) {
  const result = { ...(current || {}), ...source };
  result.sub = deterministicSubject(source._id);
  for (const field of ["createdAt", "updatedAt", "lastLoginAt"]) {
    if (!(field in source) && current && field in current) {
      result[field] = current[field];
    }
  }
  return result;
}

function getSortedDocuments(collection) {
  return collection.find({}).sort({ _id: 1 }).toArray();
}

function collectionExists(database, name) {
  return database.getCollectionNames().includes(name);
}

function assertMongoUri(uri, label) {
  if (
    typeof uri !== "string" ||
    (!uri.startsWith("mongodb://") && !uri.startsWith("mongodb+srv://"))
  ) {
    throw new Error(`${label} must be a MongoDB URI`);
  }
  const database = uri
    .replace(/^mongodb(?:\+srv)?:\/\/[^/]*\/?/, "")
    .split(/[?/#]/, 1)[0];
  if (!database) throw new Error(`${label} must include a database name`);
  return decodeURIComponent(database);
}

async function ensureIndexes(targetDb) {
  for (const [key, options] of USER_INDEXES) {
    await targetDb.users.createIndex(key, options);
  }

  if (!collectionExists(targetDb, "login_history")) {
    await targetDb.createCollection("login_history", {
      timeseries: {
        timeField: "login_time",
        metaField: "user_id",
        granularity: "seconds",
      },
    });
  } else {
    const info = targetDb
      .getCollectionInfos({ name: "login_history" })
      .find((item) => item.name === "login_history");
    if (!info || !info.options || !info.options.timeseries) {
      throw new Error(
        "Target login_history is not a time-series collection; refusing to alter it",
      );
    }
  }
  await targetDb.login_history.createIndex(
    LOGIN_HISTORY_INDEX[0],
    LOGIN_HISTORY_INDEX[1],
  );
}

async function runMigration(sourceDb, targetDb, options) {
  const anomalies = [];
  const sourceUsers = await getSortedDocuments(sourceDb.users);
  const targetUsers = await getSortedDocuments(targetDb.users);
  const sourceHistory = await getSortedDocuments(sourceDb.login_history);
  const targetHistory = collectionExists(targetDb, "login_history")
    ? await getSortedDocuments(targetDb.login_history)
    : [];
  if (collectionExists(targetDb, "login_history")) {
    const historyInfo = targetDb
      .getCollectionInfos({ name: "login_history" })
      .find((item) => item.name === "login_history");
    if (
      !historyInfo ||
      !historyInfo.options ||
      !historyInfo.options.timeseries
    ) {
      anomalies.push("Target login_history is not a time-series collection");
    }
  }
  const sourceUserIds = new Set(sourceUsers.map((user) => idKey(user._id)));

  for (const row of sourceHistory) {
    if (
      !(row.login_time instanceof Date) ||
      Number.isNaN(row.login_time.getTime())
    ) {
      anomalies.push(
        `Source login_history row ${idKey(row._id)} has invalid login_time`,
      );
    }
    if (!sourceUserIds.has(idKey(row.user_id))) {
      anomalies.push(
        `Source login_history row ${idKey(row._id)} refers to an unknown user`,
      );
    }
  }

  const sourceCheck = inspectUsers(sourceUsers, "Source", anomalies);
  const targetCheck = inspectUsers(targetUsers, "Target", anomalies);

  const sourceUserFields = new Set([
    ...sourceUsers.flatMap((user) => Object.keys(user)),
    "sub",
  ]);
  const sourceHistoryFields = new Set(
    sourceHistory.flatMap((row) => Object.keys(row)),
  );
  const expectedUsers = sourceUsers.map((user) => mergeUser(user));
  const sourceUserChecksum = checksum(
    expectedUsers,
    options.checksum,
    sourceUserFields,
  );
  const targetUserChecksum = checksum(
    targetUsers,
    options.checksum,
    sourceUserFields,
  );
  const sourceHistoryChecksum = checksum(
    sourceHistory,
    options.checksum,
    sourceHistoryFields,
  );
  const targetHistoryChecksum = checksum(
    targetHistory,
    options.checksum,
    sourceHistoryFields,
  );

  const targetUsersById = new Map(
    targetUsers.map((user) => [idKey(user._id), user]),
  );
  const crossDuplicateKeys = { name: 0, sub: 0, api_key: 0 };
  const targetUniqueValues = {
    name: new Map(),
    sub: new Map(),
    api_key: new Map(),
  };
  for (const user of targetUsers) {
    for (const field of ["name", "sub", "api_key"]) {
      if (user[field] !== undefined && user[field] !== null) {
        targetUniqueValues[field].set(canonicalJson(user[field]), user);
      }
    }
  }
  let plannedUserWrites = 0;
  let subjectConflicts = 0;
  for (const user of sourceUsers) {
    const existing = targetUsersById.get(idKey(user._id));
    const expected = mergeUser(user, existing);
    const sourceUniqueValues = {
      name: user.name,
      sub: expected.sub,
      api_key: user.api_key,
    };
    for (const field of Object.keys(sourceUniqueValues)) {
      const value = sourceUniqueValues[field];
      if (value === undefined || value === null) continue;
      const targetOwner = targetUniqueValues[field].get(canonicalJson(value));
      if (targetOwner && idKey(targetOwner._id) !== idKey(user._id)) {
        crossDuplicateKeys[field] += 1;
        anomalies.push(
          `Source user ${idKey(user._id)} ${field} conflicts with target user ${idKey(targetOwner._id)}`,
        );
      }
    }
    if (
      existing &&
      existing.sub !== undefined &&
      existing.sub !== deterministicSubject(user._id)
    ) {
      subjectConflicts += 1;
    }
    if (!existing || canonicalJson(existing) !== canonicalJson(expected)) {
      plannedUserWrites += 1;
    }
  }
  if (subjectConflicts) {
    anomalies.push(
      `${subjectConflicts} target user(s) have a different immutable sub`,
    );
  }

  const targetHistoryById = new Map(
    targetHistory.map((row) => [idKey(row._id), row]),
  );
  if (targetHistoryById.size !== targetHistory.length) {
    anomalies.push("Target login_history contains duplicate _id values");
  }
  let plannedHistoryWrites = 0;
  for (const row of sourceHistory) {
    const existing = targetHistoryById.get(idKey(row._id));
    if (!existing) plannedHistoryWrites += 1;
    else if (canonicalJson(existing) !== canonicalJson(row)) {
      anomalies.push(
        `login_history row ${idKey(row._id)} differs in target; time-series rows cannot be updated`,
      );
    }
  }

  const report = {
    mode: options.mode,
    dryRun: options.dryRun,
    checksumMode: options.checksum,
    source: { users: sourceUsers.length, login_history: sourceHistory.length },
    targetBefore: {
      users: targetUsers.length,
      login_history: targetHistory.length,
    },
    plannedWrites: {
      users: plannedUserWrites,
      login_history: plannedHistoryWrites,
    },
    duplicateKeys: {
      name:
        sourceCheck.duplicateKeys.name +
        targetCheck.duplicateKeys.name +
        crossDuplicateKeys.name,
      sub:
        sourceCheck.duplicateKeys.sub +
        targetCheck.duplicateKeys.sub +
        crossDuplicateKeys.sub,
      api_key:
        sourceCheck.duplicateKeys.api_key +
        targetCheck.duplicateKeys.api_key +
        crossDuplicateKeys.api_key,
    },
    schemaAnomalies: anomalies,
    passwordHashes: sourceCheck.passwordHashes,
    checksums: {
      users: {
        source: sourceUserChecksum,
        targetBefore: targetUserChecksum,
        matchBefore: sourceUserChecksum === targetUserChecksum,
      },
      login_history: {
        source: sourceHistoryChecksum,
        targetBefore: targetHistoryChecksum,
        matchBefore: sourceHistoryChecksum === targetHistoryChecksum,
      },
    },
    indexes: {
      users: USER_INDEXES.map(([key, indexOptions]) => ({
        ...key,
        ...indexOptions,
      })),
      login_history: { ...LOGIN_HISTORY_INDEX[0], ...LOGIN_HISTORY_INDEX[1] },
      timeSeries: {
        timeField: "login_time",
        metaField: "user_id",
        granularity: "seconds",
      },
    },
  };

  if (
    !options.dryRun &&
    (anomalies.length > 0 ||
      Object.values(report.duplicateKeys).some((count) => count > 0))
  ) {
    throw Object.assign(new Error("Migration preflight failed"), { report });
  }
  if (options.dryRun) return report;

  await ensureIndexes(targetDb);
  for (const user of sourceUsers) {
    await targetDb.users.replaceOne(
      { _id: user._id },
      mergeUser(user, targetUsersById.get(idKey(user._id))),
      { upsert: true },
    );
  }
  for (const row of sourceHistory) {
    if (!targetHistoryById.has(idKey(row._id))) {
      await targetDb.login_history.insertOne(row);
    }
  }

  const verifiedUsers = await getSortedDocuments(targetDb.users);
  const verifiedHistory = await getSortedDocuments(targetDb.login_history);
  const userChecksumAfter = checksum(
    verifiedUsers,
    options.checksum,
    sourceUserFields,
  );
  const historyChecksumAfter = checksum(
    verifiedHistory,
    options.checksum,
    sourceHistoryFields,
  );
  const parity = {
    users:
      verifiedUsers.length === sourceUsers.length &&
      userChecksumAfter === sourceUserChecksum,
    login_history:
      verifiedHistory.length === sourceHistory.length &&
      historyChecksumAfter === sourceHistoryChecksum,
  };
  report.targetAfter = {
    users: verifiedUsers.length,
    login_history: verifiedHistory.length,
  };
  report.verification = {
    users: {
      checksum: userChecksumAfter,
      countParity: verifiedUsers.length === sourceUsers.length,
      checksumParity: userChecksumAfter === sourceUserChecksum,
    },
    login_history: {
      checksum: historyChecksumAfter,
      countParity: verifiedHistory.length === sourceHistory.length,
      checksumParity: historyChecksumAfter === sourceHistoryChecksum,
    },
    parity,
  };
  if (!parity.users || !parity.login_history) {
    throw Object.assign(new Error("Migration verification failed"), { report });
  }
  return report;
}

function parseOptions() {
  const input = globalThis.IDENTITY_MIGRATION_OPTIONS || {};
  const targetUri =
    input.targetUri ||
    (typeof process !== "undefined" && process.env.IDENTITY_MONGO_URI);
  const sourceDatabase =
    input.sourceDatabase ||
    (typeof process !== "undefined" && process.env.SOURCE_MONGO_DB) ||
    db.getName();
  if (!targetUri) {
    throw new Error(
      "Set IDENTITY_MONGO_URI or IDENTITY_MIGRATION_OPTIONS.targetUri",
    );
  }
  const targetDatabase = assertMongoUri(targetUri, "Target URI");
  if (sourceDatabase === targetDatabase) {
    throw new Error("Source and target database names must be different");
  }
  return {
    targetUri,
    targetDatabase,
    sourceDatabase,
    dryRun:
      input.dryRun === true ||
      (typeof process !== "undefined" &&
        process.env.IDENTITY_MIGRATION_DRY_RUN === "true"),
    mode:
      input.mode ||
      (typeof process !== "undefined" && process.env.IDENTITY_MIGRATION_MODE) ||
      "backfill",
    checksum:
      input.checksum ||
      (typeof process !== "undefined" &&
        process.env.IDENTITY_MIGRATION_CHECKSUM) ||
      "full",
  };
}

async function main() {
  const options = parseOptions();
  if (!["backfill", "delta"].includes(options.mode)) {
    throw new Error("IDENTITY_MIGRATION_MODE must be backfill or delta");
  }
  if (!["full", "sample"].includes(options.checksum)) {
    throw new Error("IDENTITY_MIGRATION_CHECKSUM must be full or sample");
  }
  const sourceDb = db.getSiblingDB(options.sourceDatabase);
  const targetConnection = new Mongo(options.targetUri);
  const targetDb = targetConnection.getDB(options.targetDatabase);
  try {
    const report = await runMigration(sourceDb, targetDb, options);
    print(JSON.stringify(report, null, 2));
  } finally {
    await targetConnection.close();
  }
}

if (typeof db !== "undefined" && typeof Mongo !== "undefined") {
  main().catch((error) => {
    if (error.report) print(JSON.stringify(error.report, null, 2));
    const message = String(error.message).replace(
      /mongodb(?:\+srv)?:\/\/[^@\s]+@/g,
      "mongodb://[credentials-redacted]@",
    );
    print(`Identity migration failed: ${message}`);
    quit(1);
  });
}
