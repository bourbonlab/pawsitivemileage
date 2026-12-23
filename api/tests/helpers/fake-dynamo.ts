/**
 * In-memory DynamoDB for tests that go through a handler. It implements what the API uses,
 * including the parts whose absence hid bugs: conditions, all-or-nothing transactions, paged and
 * eventually consistent reads, writes that fail, and other requests changing a table in between.
 *
 *   vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
 */
type Item = Record<string, any>;
type Command = { constructor: { name: string }; input: Record<string, any> };

const KEYS: Record<string, [partition: string, sort?: string]> = {
  USERS_TABLE: ['userId'],
  VEHICLES_TABLE: ['userId', 'vehicleId'],
  FILLUPS_TABLE: ['vehicleId', 'fillupDateId'],
  MAINTENANCE_TABLE: ['vehicleId', 'serviceDateId'],
  SCHEMAS_TABLE: ['schemaId'],
  SHARING_TABLE: ['ownerUserId', 'vehicleEmailKey'],
  IDEMPOTENCY_TABLE: ['id'],
};
const MAX_TRANSACTION = 100;
const MAX_BATCH = 25;

const named = (name: string, extra: object = {}) => Object.assign(new Error(name), { name, ...extra });
/** What the real client stores: no undefined attributes, and nothing shared with the caller */
const stored = (item: Item): Item => JSON.parse(JSON.stringify(item)) as Item;

export class FakeDynamo {
  private tables = new Map<string, Map<string, Item>>();
  /** Every command sent, in order */
  sent: Command[] = [];
  /** Items per page of a query, as if they filled DynamoDB's 1 MB */
  pageSize = Infinity;
  /** Runs before each command: throw to make it fail, or change a table to act as another request */
  before?: (name: string, input: Record<string, any>) => void;
  /** What eventually consistent queries see, when it's behind (see lag()) */
  private replica?: Map<string, Map<string, Item>>;

  reset() {
    this.tables = new Map();
    this.sent = [];
    this.pageSize = Infinity;
    this.before = undefined;
    this.replica = undefined;
  }

  /** From now on, queries without ConsistentRead return the data as it is at this moment */
  lag() { this.replica = new Map([...this.tables].map(([name, rows]) => [name, new Map(rows)])); }

  put(table: string, ...items: Item[]) { for (const item of items) this.rows(table).set(this.key(table, item), stored(item)); }
  delete(table: string, key: Item) { this.rows(table).delete(this.key(table, key)); }
  /** Everything in a table, in key order */
  items(table: string): Item[] { return this.sorted(table, this.rows(table)).map(stored); }

  async send(cmd: Command): Promise<any> {
    const { constructor: { name }, input } = cmd;
    this.sent.push(cmd);
    this.before?.(name, input);
    switch (name) {
      case 'GetCommand': {
        const row = this.rows(input.TableName).get(this.key(input.TableName, input.Key));
        return { Item: row && stored(row) };
      }
      case 'QueryCommand': return this.query(input);
      case 'ScanCommand': return { Items: this.items(input.TableName) };
      case 'PutCommand':
      case 'DeleteCommand':
      case 'UpdateCommand': {
        const kind = name.replace('Command', '');
        if (!this.allowed(input)) throw named('ConditionalCheckFailedException');
        return { Attributes: this.write(kind, input) };
      }
      case 'TransactWriteCommand': return this.transact(input.TransactItems);
      case 'BatchWriteCommand': {
        for (const [table, requests] of Object.entries(input.RequestItems) as Array<[string, Item[]]>) {
          if (requests.length > MAX_BATCH) throw named('ValidationException');
          for (const { PutRequest, DeleteRequest } of requests) {
            if (PutRequest) this.put(table, PutRequest.Item);
            else this.delete(table, DeleteRequest.Key);
          }
        }
        return { UnprocessedItems: {} };
      }
      default: throw new Error(`FakeDynamo doesn't implement ${name}`);
    }
  }

  private transact(actions: Array<Record<string, Item>>) {
    const writes = actions.map((action) => Object.entries(action)[0]);
    const targets = writes.map(([, w]) => `${w.TableName} ${this.key(w.TableName, w.Item ?? w.Key)}`);
    if (writes.length > MAX_TRANSACTION || new Set(targets).size < targets.length) throw named('ValidationException');
    const passed = writes.map(([, w]) => this.allowed(w));
    if (passed.includes(false)) {
      throw named('TransactionCanceledException', { CancellationReasons: passed.map((ok) => ({ Code: ok ? 'None' : 'ConditionalCheckFailed' })) });
    }
    for (const [kind, w] of writes) this.write(kind, w);
    return {};
  }

  private write(kind: string, input: Item): Item | undefined {
    const { TableName: table } = input;
    if (kind === 'Put') return void this.put(table, input.Item);
    if (kind === 'Delete') return void this.delete(table, input.Key);
    const item = { ...input.Key, ...this.rows(table).get(this.key(table, input.Key)) };
    for (const [, name, value] of (input.UpdateExpression as string).matchAll(/([#\w]+) = (:\w+)/g)) {
      item[input.ExpressionAttributeNames?.[name] ?? name] = input.ExpressionAttributeValues[value];
    }
    this.put(table, item);
    return stored(item);
  }

  /** Conditions of the forms the API uses: `attribute_not_exists(a)`, `a = :b`, `a < :b`, joined with OR */
  private allowed(input: Item): boolean {
    if (!input.ConditionExpression) return true;
    const row = this.rows(input.TableName).get(this.key(input.TableName, input.Item ?? input.Key));
    return (input.ConditionExpression as string).split(' OR ').some((term) => {
      const missing = /^attribute_not_exists\((\w+)\)$/.exec(term);
      if (missing) return row?.[missing[1]] === undefined;
      const compare = /^([#\w]+) ([=<]) (:\w+)$/.exec(term);
      if (!compare) throw new Error(`FakeDynamo can't evaluate: ${term}`);
      const actual = row?.[input.ExpressionAttributeNames?.[compare[1]] ?? compare[1]];
      const expected = input.ExpressionAttributeValues[compare[3]];
      return actual !== undefined && (compare[2] === '=' ? actual === expected : actual < expected);
    });
  }

  private query(input: Item) {
    const table = input.TableName as string;
    const source = (!input.ConsistentRead && this.replica?.get(table)) || this.rows(table);
    const names = input.IndexName ? [`${input.IndexName}PK`, `${input.IndexName}SK`] : KEYS[table];
    let rows = this.sorted(table, source);
    (input.KeyConditionExpression as string).split(' AND ').forEach((term, i) => {
      const value = input.ExpressionAttributeValues[/:\w+/.exec(term)![0]];
      const matches = term.startsWith('begins_with') ? (key: string) => key.startsWith(value) : term.includes('>=') ? (key: string) => key >= value : (key: string) => key === value;
      rows = rows.filter((row) => typeof row[names[i]!] === 'string' && matches(row[names[i]!]));
    });
    if (input.ScanIndexForward === false) rows.reverse();

    const after = input.ExclusiveStartKey && this.key(table, input.ExclusiveStartKey);
    const start = after ? rows.findIndex((row) => this.key(table, row) === after) + 1 : 0;
    const end = start + Math.min(this.pageSize, input.Limit ?? Infinity);
    const page = rows.slice(start, end);
    const last = page.at(-1);
    return {
      Items: page.map(stored),
      Count: page.length,
      ...(end < rows.length && last && { LastEvaluatedKey: Object.fromEntries(KEYS[table].map((k) => [k, last[k!]])) }),
    };
  }

  private rows(table: string): Map<string, Item> {
    if (!KEYS[table]) throw new Error(`FakeDynamo doesn't know the table ${table}`);
    if (!this.tables.has(table)) this.tables.set(table, new Map());
    return this.tables.get(table)!;
  }

  private key(table: string, item: Item): string {
    return KEYS[table].map((name) => {
      if (typeof item[name!] !== 'string') throw named('ValidationException', { message: `${table}: ${name} must be a string` });
      return item[name!];
    }).join('|');
  }

  private sorted(table: string, rows: Map<string, Item>): Item[] {
    return [...rows.values()].sort((a, b) => (this.key(table, a) < this.key(table, b) ? -1 : 1));
  }
}
