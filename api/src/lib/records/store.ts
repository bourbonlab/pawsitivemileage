/**
 * Storage for a vehicle's dated records (fill-ups and maintenance): the one place that knows how
 * they are keyed, read and written. Callers read a vehicle's records and ask for a change:
 *
 * - A record is stored once, under sort key `{date}#{id}`. A stored key can disagree with the
 *   record's date if the date was changed outside the API, leaving a second copy. Reads return
 *   one copy per record, and the next change removes the others.
 * - Every change is one DynamoDB transaction, so moving a record to another date can't lose it.
 * - Each write is conditional on the version that was read. If someone else changed a record in
 *   the meantime, the change is worked out again from the current records, so an edit can't
 *   bring back a deleted record or undo another edit.
 * - Values derived from neighbouring records (MPG and so on) are recalculated on every change,
 *   and only the records whose values differ are written.
 */
import { BatchWriteCommand, QueryCommand, TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { CONFLICT_MESSAGE } from '../concurrency.js';
import { getDocClient, getTableName } from '../dynamo.js';
import { Failure } from '../failure.js';
import { queryPage, type Page, type PageRequest } from '../pagination.js';

/** The vehicle a record belongs to. Records are always attributed to the vehicle's owner. */
export interface VehicleRef {
  vehicleId: string;
  ownerUserId: string;
}

interface DatedRecord {
  vehicleId: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
}

/** What differs between the kinds of record */
export interface RecordKind<T extends DatedRecord> {
  /** Environment variable with the table name */
  table: string;
  /** Used in "… not found" */
  label: string;
  sortKeyName: string;
  id: (record: T) => string;
  date: (record: T) => string;
  /** Index attributes stored with the record */
  indexKeys: (record: T) => Record<string, string>;
  /** Order of the history among records with the same date (default: by ID, i.e. creation time) */
  compareSameDate?: (a: T, b: T) => number;
  /** Fields calculated from the neighbouring records, and how to calculate them */
  derived?: { fields: ReadonlyArray<keyof T & string>; calculate: (history: T[]) => T[] };
  /** Throws a Failure if a new or moved record doesn't fit between its neighbours */
  checkFits?: (record: T, previous: T | undefined, next: T | undefined) => void;
}

export interface ChangeOptions<T> {
  /** If-Match: refuse the change unless the record still has this updatedAt */
  expectedUpdatedAt?: string;
  /** Returns the edited record. May run again if the record changed while it was being saved. */
  edit: (current: T) => T | Promise<T>;
}

export interface AddManyResult {
  stored: number;
  errors: string[];
}

type Item = Record<string, unknown>;
type Write = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

/** DynamoDB's limit on one transaction */
const MAX_TRANSACTION = 100;
/** DynamoDB's limit on one batch write */
const MAX_BATCH = 25;
const MAX_ATTEMPTS = 6;

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** Exponential, with jitter so that competing requests spread out */
const backoff = (attempt: number) => wait(Math.min(1000, 25 * 2 ** attempt) * (0.5 + Math.random() / 2));

/** True when a transaction was refused because a record changed or was being changed */
function lostRace(err: unknown): boolean {
  const { name, CancellationReasons: reasons } = err as { name?: string; CancellationReasons?: Array<{ Code?: string }> };
  if (name === 'TransactionConflictException') return true;
  return name === 'TransactionCanceledException' && !!reasons
    && reasons.some((r) => r.Code === 'ConditionalCheckFailed' || r.Code === 'TransactionConflict')
    && reasons.every((r) => !r.Code || r.Code === 'None' || r.Code === 'ConditionalCheckFailed' || r.Code === 'TransactionConflict');
}

export function recordStore<T extends DatedRecord>(kind: RecordKind<T>) {
  const sortKey = (record: T) => `${kind.date(record)}#${kind.id(record)}`;
  const storedKey = (item: T) => (item as unknown as Item)[kind.sortKeyName] as string | undefined;

  const compare = (a: T, b: T) => kind.date(a).localeCompare(kind.date(b))
    || kind.compareSameDate?.(a, b)
    || kind.id(a).localeCompare(kind.id(b));
  const derive = (history: T[]) => (kind.derived ? kind.derived.calculate(history) : history);

  const partition = (vehicleId: string) => ({
    TableName: getTableName(kind.table),
    KeyConditionExpression: 'vehicleId = :vid',
    ExpressionAttributeValues: { ':vid': vehicleId },
  });

  /** One copy of each record, in history order, and every key each record is stored under */
  function canonical(items: T[]): { history: T[]; keys: Map<string, string[]> } {
    const copies = new Map<string, T[]>();
    for (const item of items) copies.set(kind.id(item), [...(copies.get(kind.id(item)) ?? []), item]);

    const history: T[] = [];
    const keys = new Map<string, string[]>();
    for (const [id, all] of copies) {
      // The copy whose key matches its date wins, else the latest edit
      history.push(all.find((c) => storedKey(c) === sortKey(c))
        ?? [...all].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0]);
      keys.set(id, all.flatMap((c) => storedKey(c) ?? []));
    }
    return { history: history.sort(compare), keys };
  }

  async function load(vehicleId: string, consistent: boolean) {
    const items: T[] = [];
    let ExclusiveStartKey: Item | undefined;
    do {
      const result = await getDocClient().send(new QueryCommand({ ...partition(vehicleId), ConsistentRead: consistent, ExclusiveStartKey }));
      items.push(...((result.Items ?? []) as T[]));
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return canonical(items);
  }

  const toItem = (vehicle: VehicleRef, record: T): Item => {
    const owned = { ...record, userId: vehicle.ownerUserId };
    return { ...(owned as unknown as Item), [kind.sortKeyName]: sortKey(owned), ...kind.indexKeys(owned) };
  };

  /** The writes that turn `before` into `after`. `editedId` is the record being added or changed. */
  function writes(vehicle: VehicleRef, before: Awaited<ReturnType<typeof load>>, after: T[], editedId?: string): Write[] {
    const TableName = getTableName(kind.table);
    const key = (sk: string) => ({ vehicleId: vehicle.vehicleId, [kind.sortKeyName]: sk });
    const unchanged = (record: T) => ({
      ConditionExpression: '#updatedAt = :seen',
      ExpressionAttributeNames: { '#updatedAt': 'updatedAt' },
      ExpressionAttributeValues: { ':seen': record.updatedAt },
    });

    const edited: Write[] = [];
    const others: Write[] = [];
    const remaining = new Set(after.map(kind.id));
    const old = new Map(before.history.map((r) => [kind.id(r), r]));

    for (const record of before.history) {
      if (remaining.has(kind.id(record))) continue;
      const main = storedKey(record);
      for (const sk of before.keys.get(kind.id(record)) ?? []) {
        edited.push({ Delete: { TableName, Key: key(sk), ...(sk === main && unchanged(record)) } });
      }
    }

    for (const record of after) {
      const id = kind.id(record);
      const target = id === editedId ? edited : others;
      const previous = old.get(id);
      if (!previous) {
        target.push({ Put: { TableName, Item: toItem(vehicle, record), ConditionExpression: 'attribute_not_exists(vehicleId)' } });
        continue;
      }
      const main = storedKey(previous);
      const newKey = sortKey(record);
      const moved = main !== newKey;
      if (id === editedId || moved) {
        // Moving to a new key: the version check goes on the delete of the old one
        target.push({ Put: { TableName, Item: toItem(vehicle, record), ...(!moved && unchanged(previous)) } });
      } else {
        const fields = (kind.derived?.fields ?? []).filter((f) => (record[f] ?? null) !== (previous[f] ?? null));
        if (fields.length > 0) {
          const check = unchanged(previous);
          target.push({ Update: {
            TableName, Key: key(newKey), ConditionExpression: check.ConditionExpression,
            UpdateExpression: `SET ${fields.map((_, i) => `#f${i} = :f${i}`).join(', ')}`,
            ExpressionAttributeNames: { ...check.ExpressionAttributeNames, ...Object.fromEntries(fields.map((f, i) => [`#f${i}`, f])) },
            ExpressionAttributeValues: { ...check.ExpressionAttributeValues, ...Object.fromEntries(fields.map((f, i) => [`:f${i}`, record[f] ?? null])) },
          } });
        }
      }
      for (const sk of before.keys.get(id) ?? []) {
        if (sk !== newKey) target.push({ Delete: { TableName, Key: key(sk), ...(sk === main && unchanged(previous)) } });
      }
    }
    return [...edited, ...others];
  }

  const commit = (TransactItems: Write[]) => getDocClient().send(new TransactWriteCommand({ TransactItems }));

  /**
   * Work out a change from the current records and save it, starting again if they changed
   * meanwhile. `plan` returns the history after the change, or null when there's nothing to do.
   */
  async function transact(vehicle: VehicleRef, plan: (history: T[]) => Promise<{ after: T[]; editedId?: string } | null>): Promise<T[]> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const before = await load(vehicle.vehicleId, true);
      const planned = await plan(before.history);
      if (!planned) return before.history;
      const after = derive([...planned.after].sort(compare));
      const all = writes(vehicle, before, after, planned.editedId);
      try {
        if (all.length > 0) await commit(all.slice(0, MAX_TRANSACTION));
      } catch (err) {
        if (!lostRace(err)) throw err;
        await backoff(attempt);
        continue;
      }
      // The change itself was in that transaction. What didn't fit are derived values of other
      // records (e.g. the first recalculation after a formula changed): keep going until done.
      return all.length > MAX_TRANSACTION ? recalculate(vehicle) : after;
    }
    throw new Failure('CONFLICT', CONFLICT_MESSAGE);
  }

  const recalculate = (vehicle: VehicleRef): Promise<T[]> => transact(vehicle, async (history) => ({ after: history }));

  function checkFits(record: T, others: T[]) {
    if (!kind.checkFits) return;
    const history = [...others, record].sort(compare);
    const at = history.indexOf(record);
    kind.checkFits(record, history[at - 1], history[at + 1]);
  }

  const byId = (history: T[], id: string) => history.find((r) => kind.id(r) === id);
  const saved = (history: T[], id: string) => byId(history, id)!;
  const notFound = () => new Failure('NOT_FOUND', `${kind.label} not found`);


  return {
    /** Every record of a vehicle, oldest first */
    async all(vehicleId: string): Promise<T[]> {
      return (await load(vehicleId, false)).history;
    },

    /** A page of records, or all of them when the request has no limit */
    async page(vehicleId: string, request: PageRequest): Promise<Page<T>> {
      if (request.limit !== undefined) return queryPage<T>(partition(vehicleId), { key: 'vehicleId', value: vehicleId }, request);
      const items = (await load(vehicleId, false)).history;
      return { items: request.order === 'desc' ? items.reverse() : items };
    },

    async find(vehicleId: string, id: string): Promise<T> {
      const record = byId((await load(vehicleId, false)).history, id);
      if (!record) throw notFound();
      return record;
    },

    /** Add a record. Adding the same ID again (a retried request) returns the one already stored. */
    async add(vehicle: VehicleRef, record: T): Promise<T> {
      const id = kind.id(record);
      return saved(await transact(vehicle, async (history) => {
        if (byId(history, id)) return null;
        checkFits(record, history);
        return { after: [...history, record], editedId: id };
      }), id);
    },

    /** Edit a record. Returns it as saved, with the version it replaced. */
    async change(vehicle: VehicleRef, id: string, { expectedUpdatedAt, edit }: ChangeOptions<T>): Promise<{ record: T; previous: T }> {
      let previous!: T;
      const history = await transact(vehicle, async (current) => {
        const existing = byId(current, id);
        if (!existing) throw notFound();
        if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== existing.updatedAt) throw new Failure('CONFLICT', CONFLICT_MESSAGE);
        previous = existing;
        const record = await edit(existing);
        const others = current.filter((r) => r !== existing);
        // Only when it moves: an imported history can already be out of order, and editing the
        // notes of such a record must still work
        if (sortKey(record) !== sortKey(existing) || kind.compareSameDate?.(record, existing)) checkFits(record, others);
        return { after: [...others, record], editedId: id };
      });
      return { record: saved(history, id), previous };
    },

    /** Delete a record. Returns it as it was. */
    async remove(vehicle: VehicleRef, id: string): Promise<T> {
      let removed: T | undefined;
      await transact(vehicle, async (history) => {
        const existing = byId(history, id);
        // On a second attempt it may have been deleted by someone else: that's what was asked for
        if (!existing) {
          if (removed) return null;
          throw notFound();
        }
        removed = existing;
        return { after: history.filter((r) => r !== existing) };
      });
      return removed!;
    },

    /**
     * Add many records (an import). Not one transaction: records that can't be stored are counted
     * and reported, and the rest are kept.
     */
    async addMany(vehicle: VehicleRef, records: T[]): Promise<AddManyResult> {
      const added = new Set(records.map(kind.id));
      const { history } = await load(vehicle.vehicleId, true);
      const items = derive([...history, ...records].sort(compare)).filter((r) => added.has(kind.id(r))).map((r) => toItem(vehicle, r));

      let stored = 0;
      const errors: string[] = [];
      for (let i = 0; i < items.length; i += MAX_BATCH) {
        const batch = items.slice(i, i + MAX_BATCH);
        const { unsaved, reason } = await writeBatch(batch);
        stored += batch.length - unsaved;
        if (unsaved > 0) errors.push(`${unsaved} of rows ${i + 1}-${i + batch.length} (by date) not saved: ${reason}`);
      }
      // Existing records next to the new ones, and the neighbours of any that weren't stored
      if (stored > 0 && kind.derived) {
        try {
          await recalculate(vehicle);
        } catch (err) {
          errors.push(`Records were saved, but their metrics need a recalculation: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return { stored, errors };
    },

    /** Recalculate derived values and remove stale copies. Returns the number of records. */
    async recalculate(vehicle: VehicleRef): Promise<number> {
      return (await recalculate(vehicle)).length;
    },
  };

  async function writeBatch(items: Item[]): Promise<{ unsaved: number; reason?: string }> {
    const TableName = getTableName(kind.table);
    let requests: Array<Record<string, unknown>> = items.map((Item) => ({ PutRequest: { Item } }));
    try {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const result = await getDocClient().send(new BatchWriteCommand({ RequestItems: { [TableName]: requests } }));
        requests = (result.UnprocessedItems?.[TableName] ?? []) as typeof requests;
        if (requests.length === 0) return { unsaved: 0 };
        await backoff(attempt);
      }
      return { unsaved: requests.length, reason: 'the database is busy; try again' };
    } catch (err) {
      return { unsaved: requests.length, reason: err instanceof Error ? err.message : 'unknown error' };
    }
  }
}
