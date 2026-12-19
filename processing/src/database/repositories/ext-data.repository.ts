import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  buildQueryPipeline,
  DataQuery,
  isObjectId,
  limitFor,
  PageableResponse,
  skipFor,
} from "@svitlo-power/shared-typescript";
import {
  ExtDataDocument,
  ExtDataSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model, PipelineStage, Types } from "mongoose";
import { documentId, LeanDocument, toObjectId } from "./repository.utils.js";

/** `ExtData` view. */
export interface ExtDataRecord {
  id: string;
  userId: string;
  gridState: boolean;
  receivedAt: Date;
}

/** Fields a caller may filter or sort on, mirroring the Beanie model. */
const EXT_DATA_COLUMNS = [
  "_id",
  "id",
  "user_id",
  "grid_state",
  "received_at",
] as const;

/**
 * Paginated, sortable, filterable access to `ext_data`.
 *
 * Mirrors `ExtDataRepository` from `back-end/app/repositories/implementations/
 * ext_data.py`, which is the only Phase 6 list route that goes through
 * `BaseReadRepository.get_data` and therefore the only paginated one.
 *
 * Sorting by `user_id` joins `users` first, because the legacy pipeline does a
 * `$lookup`/`$unwind` and sorts on `user.name`.
 */
@Injectable()
export class ExtDataRepository {
  constructor(
    @InjectModel("ExtData")
    private readonly model: Model<ExtDataDocument>,
  ) {}

  async getExtData(
    query: DataQuery,
    identityUserNames?: ReadonlyMap<string, string>,
  ): Promise<PageableResponse<ExtDataRecord>> {
    const sortWithIdentityUsers =
      query.sorting?.column === "user_id" && identityUserNames !== undefined;
    const databaseQuery = sortWithIdentityUsers
      ? { ...query, paging: null, sorting: null }
      : query;
    const pipeline = buildQueryPipeline(
      databaseQuery,
      EXT_DATA_COLUMNS,
      sortWithIdentityUsers ? [] : referenceJoins(query),
      // Processing depends on mongoose, so it can build real ObjectIds; the
      // shared builder defaults to the hex string for consumers that cannot.
      (hex) => Types.ObjectId.createFromHexString(hex),
    );

    if (sortWithIdentityUsers && identityUserNames) {
      const documents = await this.model
        .aggregate<LeanDocument<ExtDataSchemaClass>>(pipeline)
        .exec();
      const sortOrder = query.sorting?.order === "desc" ? -1 : 1;
      const matched = documents.filter((document) =>
        identityUserNames.has(String(document.user_id)),
      );
      matched.sort((left, right) => {
        const leftName = identityUserNames.get(String(left.user_id)) ?? "";
        const rightName = identityUserNames.get(String(right.user_id)) ?? "";
        return leftName < rightName
          ? -sortOrder
          : leftName > rightName
            ? sortOrder
            : 0;
      });
      const offset = skipFor(query);
      return {
        data: matched
          .slice(offset, offset + limitFor(query))
          .map(toExtDataRecord),
        paging: {
          page: query.paging?.page ?? 0,
          pageSize: limitFor(query),
          total: matched.length,
        },
      };
    }

    // `$facet` gives the page and the total in one round trip, exactly as
    // `PageableRepository.get_paged_data` does.
    const [result] = await this.model
      .aggregate<{
        data: LeanDocument<ExtDataSchemaClass>[];
        total: { count: number }[];
      }>([
        ...pipeline,
        {
          $facet: {
            data: [{ $skip: skipFor(query) }, { $limit: limitFor(query) }],
            total: [{ $count: "count" }],
          },
        },
      ])
      .exec();

    const documents = result?.data ?? [];
    return {
      data: documents.map(toExtDataRecord),
      paging: {
        page: query.paging?.page ?? 0,
        pageSize: limitFor(query),
        total: result?.total[0]?.count ?? 0,
      },
    };
  }

  async getExtDataById(extDataId: string): Promise<ExtDataRecord | null> {
    if (!isObjectId(extDataId)) return null;
    const document = await this.model
      .findById(extDataId)
      .lean<LeanDocument<ExtDataSchemaClass> | null>()
      .exec();
    return document === null ? null : toExtDataRecord(document);
  }

  async addExtData(
    userId: string,
    gridState: boolean,
    date: Date,
  ): Promise<string> {
    const created = await this.model.create({
      // `user_id` is the time-series `meta_field`: it must be stored as an
      // ObjectId, exactly as the Python `ExtData(user_id=PydanticObjectId(...))`
      // writes it. Storing the hex string here would make the row invisible to
      // `getLastExtDataByUserId`, which queries by ObjectId.
      user_id: toObjectId(userId),
      grid_state: gridState,
      received_at: date,
    });
    return documentId(created.toObject() as LeanDocument<ExtDataSchemaClass>);
  }

  async delete(extDataId: string): Promise<boolean> {
    const result = await this.model.deleteOne({ _id: extDataId });
    return result.deletedCount > 0;
  }

  /**
   * Most recent observation for a user, or `null`.
   *
   * Mirrors `ExtDataReadRepository.get_last_ext_data_by_user_id`, which sorts
   * on `received_at` descending and takes the first document.
   */
  async getLastExtDataByUserId(userId: string): Promise<ExtDataRecord | null> {
    const document = await this.model
      .findOne({ user_id: toObjectId(userId) })
      .sort({ received_at: -1 })
      .lean<LeanDocument<ExtDataSchemaClass> | null>()
      .exec();
    return document === null ? null : toExtDataRecord(document);
  }

  /** Removes observations older than `keepDays`, as `delete_old_data` does. */
  async deleteOldData(keepDays: number): Promise<void> {
    const timeout = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);
    await this.model.deleteMany({ received_at: { $lt: timeout } });
  }

  /** Ids of observations older than `timeout`, for the shadow deletion list. */
  async findOlderThanIds(timeout: Date): Promise<string[]> {
    const documents = await this.model
      .find({ received_at: { $lt: timeout } })
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();
    return documents.map((document) => String(document._id));
  }

  /**
   * Observations in `[start, end]`, oldest first.
   *
   * Mirrors `ExtDataReadRepository.get_ext_data_statistics`.
   */
  async getExtDataStatistics(
    userId: string,
    start: Date,
    end: Date,
  ): Promise<ExtDataRecord[]> {
    const documents = await this.model
      .find({
        user_id: toObjectId(userId),
        received_at: { $gte: start, $lte: end },
      })
      .sort({ received_at: 1 })
      .lean<LeanDocument<ExtDataSchemaClass>[]>()
      .exec();
    return documents.map(toExtDataRecord);
  }

  /**
   * Most recent observation strictly before `before`, or null.
   *
   * Mirrors `ExtDataReadRepository.get_last_ext_data_before_date`.
   */
  async getLastExtDataBeforeDate(
    userId: string,
    before: Date,
  ): Promise<ExtDataRecord | null> {
    const document = await this.model
      .findOne({
        user_id: toObjectId(userId),
        received_at: { $lt: before },
      })
      .sort({ received_at: -1 })
      .lean<LeanDocument<ExtDataSchemaClass> | null>()
      .exec();
    return document === null ? null : toExtDataRecord(document);
  }
}

function referenceJoins(query: DataQuery): PipelineStage[] {
  if (query.sorting?.column === "user_id") {
    return [
      {
        $lookup: {
          from: "users",
          localField: "user_id",
          foreignField: "_id",
          as: "user",
        },
      },
      { $unwind: "$user" },
    ];
  }
  return [];
}

function toExtDataRecord(
  document: LeanDocument<ExtDataSchemaClass>,
): ExtDataRecord {
  return {
    id: documentId(document),
    userId: String(document.user_id),
    gridState: document.grid_state,
    receivedAt: document.received_at,
  };
}
