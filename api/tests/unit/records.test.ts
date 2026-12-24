/**
 * Fill-ups and maintenance records through their handlers, on an in-memory DynamoDB. Most of
 * these were bugs: an edit or a failed write that lost a record, a deleted record coming back,
 * a retry that created a duplicate, metrics that were wrong or missing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeDynamo } from '../helpers/fake-dynamo';
import { OWNER, VEHICLE, fillup, id, maintenance, request, vehicle, type Handler, type RequestOptions } from '../helpers/api';

const db = new FakeDynamo();
const deletedFiles: string[] = [];
let csv = '';
/** S3 refuses to delete this one */
let failingFile: string | undefined;
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
vi.mock('@aws-sdk/client-s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class {
    async send(cmd: { constructor: { name: string }; input: { Key: string } }) {
      if (cmd.constructor.name === 'DeleteObjectCommand') {
        if (cmd.input.Key === failingFile) throw new Error('simulated S3 failure');
        deletedFiles.push(cmd.input.Key);
      }
      return { ContentLength: csv.length, Body: { transformToString: async () => csv } };
    }
  },
}));
process.env.PHOTOS_BUCKET = 'photos-test';

const { handler: fillups } = await import('../../src/handlers/fillupCrud');
const { handler: services } = await import('../../src/handlers/maintenanceCrud');
const { handler: imports } = await import('../../src/handlers/importData');
const { handler: vehicles } = await import('../../src/handlers/vehicleCrud');
const { handler: analytics } = await import('../../src/handlers/analytics');

const at = (path: string) => `/v1/vehicles/${VEHICLE}${path}`;
const list = (query?: Record<string, string>) => request(fillups, 'GET', at('/fillups'), { query });
const add = (body: object, options: RequestOptions = {}) => request(fillups, 'POST', at('/fillups'), { ...options, body: { currencySpent: 40, gallonsAdded: 10, ...body } });
const edit = (n: number, body: object, headers = {}) => request(fillups, 'PUT', at(`/fillups/${id(n)}`), { params: { fillupId: id(n) }, body, headers });
const remove = (n: number) => request(fillups, 'DELETE', at(`/fillups/${id(n)}`), { params: { fillupId: id(n) } });
const removeService = (n: number) => request(services, 'DELETE', at(`/maintenance/${id(n)}`), { params: { recordId: id(n) } });
const editService = (n: number, body: object, headers = {}) => request(services, 'PUT', at(`/maintenance/${id(n)}`), { params: { recordId: id(n) }, body, headers });

const stored = (n: number) => [...db.items('FILLUPS_TABLE'), ...db.items('MAINTENANCE_TABLE')].filter((r) => (r.fillupId ?? r.recordId) === id(n));
const count = () => db.items('FILLUPS_TABLE').length;
/** Every write fails, or those matching a command name */
const failWrites = (pattern = /Put|Update|Delete|Write/) => { db.before = (name) => { if (pattern.test(name)) throw new Error('simulated DynamoDB failure'); }; };
/** Another request changes the table just before the first write of this one */
const meanwhile = (change: () => void) => { db.before = (name) => { if (name === 'TransactWriteCommand') { db.before = undefined; change(); } }; };

beforeEach(() => {
  db.reset();
  db.put('VEHICLES_TABLE', vehicle);
  deletedFiles.length = 0;
  failingFile = undefined;
});

describe('a write that fails changes nothing', () => {
  it.each([
    ['fill-up', () => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000), fillup(2, '2026-02-01', 1300)), () => edit(1, { date: '2026-01-02' })],
    ['maintenance record', () => db.put('MAINTENANCE_TABLE', maintenance(1, '2026-01-01')), () => editService(1, { datePerformed: '2026-01-02' })],
  ])('moving a %s to another date', async (_kind, given, change) => {
    given();
    failWrites();
    expect((await change()).status).toBe(500);
    expect(stored(1)).toHaveLength(1);
  });

  it.each([
    ['fill-up', (r: object) => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000, r)), () => edit(1, { receiptPhotoKey: null })],
    ['maintenance record', (r: object) => db.put('MAINTENANCE_TABLE', maintenance(1, '2026-01-01', r)), () => editService(1, { receiptPhotoKey: null })],
  ])("removing a %s's receipt deletes the file only once the record is saved", async (_kind, given, change) => {
    given({ receiptPhotoKey: 'receipt.jpg' });
    failWrites();
    expect((await change()).status).toBe(500);
    expect(deletedFiles).toEqual([]);
    expect(stored(1)[0].receiptPhotoKey).toBe('receipt.jpg');

    db.before = undefined;
    expect((await change()).status).toBe(200);
    expect(deletedFiles).toEqual(['receipt.jpg']);
    expect(stored(1)[0]).not.toHaveProperty('receiptPhotoKey');
  });
});

describe.each([
  { kind: 'fill-up', given: (r: object) => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000, r)), change: edit, del: remove, create: (body: object) => add({ date: '2026-05-01', odometerReading: 5000, ...body }) },
  {
    kind: 'maintenance record', given: (r: object) => db.put('MAINTENANCE_TABLE', maintenance(1, '2026-01-01', r)), change: editService, del: removeService,
    create: (body: object) => request(services, 'POST', at('/maintenance'), { body: { customTypeName: 'Tires', datePerformed: '2026-05-01', odometerAtService: 5000, cost: 1, ...body } }),
  },
])('files on a $kind', ({ given, change, del, create }) => {
  const file = (name: string) => `${OWNER}/${VEHICLE}/receipt-photo/${name}`;
  const [a, b, c] = ['a.jpg', 'b.pdf', 'c.jpg'].map(file);
  const keys = (record: Record<string, unknown>) => [record.receiptPhotoKeys, record.receiptPhotoKey];

  it('keeps the list and its first file', async () => {
    const { status, data } = await create({ receiptPhotoKeys: [a, b, a] });
    expect(status).toBe(201);
    expect(keys(data)).toEqual([[a, b], a]);
  });

  it('a client that sends one file creates a list of one', async () => {
    expect(keys((await create({ receiptPhotoKey: a })).data)).toEqual([[a], a]);
  });

  it('replaces the list and deletes only the files left out', async () => {
    given({ receiptPhotoKey: a, receiptPhotoKeys: [a, b] });
    expect(keys((await change(1, { receiptPhotoKeys: [b, c] })).data)).toEqual([[b, c], b]);
    expect(deletedFiles).toEqual([a]);
  });

  it.each([[null], [[]]])('receiptPhotoKeys: %j removes every file', async (receiptPhotoKeys) => {
    given({ receiptPhotoKey: a, receiptPhotoKeys: [a, b] });
    expect((await change(1, { receiptPhotoKeys })).status).toBe(200);
    expect(keys(stored(1)[0])).toEqual([undefined, undefined]);
    expect(deletedFiles.sort()).toEqual([a, b]);
  });

  it('adds to a record stored with a single file, and stores no request-only field', async () => {
    given({ receiptPhotoKey: 'old/key.jpg' });
    expect(keys((await change(1, { addReceiptPhotoKeys: [b, c] })).data)).toEqual([['old/key.jpg', b, c], 'old/key.jpg']);
    expect(stored(1)[0]).not.toHaveProperty('addReceiptPhotoKeys');
    expect(deletedFiles).toEqual([]);
  });

  it.each([
    ['sending back the first', { receiptPhotoKey: a }, [a, b], []],
    ['removing it', { receiptPhotoKey: null }, [b], [a]],
    ['replacing it', { receiptPhotoKey: c }, [c, b], [a]],
    ['editing something else', { notes: 'x' }, [a, b], []],
  ])('a client that knows one file keeps the others when %s', async (_what, body, expected, deleted) => {
    given({ receiptPhotoKey: a, receiptPhotoKeys: [a, b] });
    expect(keys((await change(1, body)).data)).toEqual([expected, expected[0]]);
    expect(deletedFiles).toEqual(deleted);
  });

  it.each(['receiptPhotoKeys', 'addReceiptPhotoKeys'])("refuses another user's file in %s", async (field) => {
    given({ receiptPhotoKey: a });
    expect(await change(1, { [field]: [`someone/${VEHICLE}/receipt-photo/x.jpg`] })).toMatchObject({ status: 400, error: expect.stringContaining(field) });
    expect(deletedFiles).toEqual([]);
  });

  it.each([
    ['a list', { receiptPhotoKey: a, receiptPhotoKeys: [a, b] }, [a, b]],
    ['a single file', { receiptPhotoKey: 'old/key.jpg' }, ['old/key.jpg']],
    ['no files', {}, []],
  ])('deleting a record with %s deletes its files, once the record is gone', async (_what, files, expected) => {
    given(files);
    failWrites();
    expect((await del(1)).status).toBe(500);
    expect(stored(1)).toHaveLength(1);
    expect(deletedFiles).toEqual([]);

    db.before = undefined;
    expect(await del(1)).toMatchObject({ status: 200, data: { deleted: true } });
    expect(stored(1)).toHaveLength(0);
    expect([...deletedFiles].sort()).toEqual(expected);
  });

  it("a delete still succeeds when a file can't be deleted", async () => {
    given({ receiptPhotoKeys: [a, b] });
    failingFile = a;
    expect((await del(1)).status).toBe(200);
    expect(stored(1)).toHaveLength(0);
    expect(deletedFiles).toEqual([b]);
  });

  it('refuses more than 20 files, also when added one at a time', async () => {
    const many = Array.from({ length: 21 }, (_, i) => file(`${i}.jpg`));
    expect(await create({ receiptPhotoKeys: many })).toMatchObject({ status: 400, error: 'receiptPhotoKeys must have at most 20 items' });
    given({ receiptPhotoKeys: many.slice(0, 20) });
    expect(await change(1, { addReceiptPhotoKeys: [a] })).toMatchObject({ status: 400, error: 'A record can have at most 20 files' });
  });
});

describe('two requests at once', () => {
  beforeEach(() => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000), fillup(2, '2026-02-01', 1300)));

  it("an edit doesn't bring back a fill-up deleted meanwhile", async () => {
    meanwhile(() => db.delete('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000)));
    expect((await edit(2, { notes: 'x' })).status).toBe(200);
    expect(stored(1)).toHaveLength(0);
    expect(stored(2)[0]).toMatchObject({ notes: 'x' });
  });

  it("editing a fill-up that's deleted meanwhile is a 404", async () => {
    meanwhile(() => db.delete('FILLUPS_TABLE', fillup(2, '2026-02-01', 1300)));
    expect((await edit(2, { notes: 'x' })).status).toBe(404);
    expect(stored(2)).toHaveLength(0);
  });

  it('edits of different fields are both kept', async () => {
    meanwhile(() => db.put('FILLUPS_TABLE', fillup(2, '2026-02-01', 1300, { stationName: 'Shell', updatedAt: '2026-03-01T00:00:00.000Z' })));
    expect((await edit(2, { notes: 'x' })).data).toMatchObject({ notes: 'x', stationName: 'Shell' });
  });

  it('with If-Match, an edit in between is a 409 and nothing is written', async () => {
    meanwhile(() => db.put('FILLUPS_TABLE', fillup(2, '2026-02-01', 1300, { stationName: 'Shell', updatedAt: '2026-03-01T00:00:00.000Z' })));
    expect(await edit(2, { notes: 'x' }, { 'if-match': `"${vehicle.updatedAt}"` })).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(stored(2)[0]).not.toHaveProperty('notes');
  });

  it('gives up with a 409 when the record keeps changing', async () => {
    let version = 0;
    db.before = (name) => {
      if (name === 'TransactWriteCommand') db.put('FILLUPS_TABLE', fillup(2, '2026-02-01', 1300, { updatedAt: `v${version++}` }));
    };
    expect((await edit(2, { notes: 'x' })).status).toBe(409);
  });

  it("a delete that reads old data doesn't put the fill-up back", async () => {
    db.lag();
    expect((await remove(2)).status).toBe(200);
    expect(stored(2)).toHaveLength(0);
    expect(stored(1)).toHaveLength(1);
  });
});

describe('long histories', () => {
  it('finds records past the first DynamoDB page', async () => {
    for (let n = 1; n <= 5; n++) {
      db.put('FILLUPS_TABLE', fillup(n, `2026-0${n}-01`, 1000 * n));
      db.put('MAINTENANCE_TABLE', maintenance(n, `2026-0${n}-01`));
    }
    db.pageSize = 2;
    expect((await list()).data).toHaveLength(5);
    expect((await request(fillups, 'GET', at(`/fillups/${id(5)}`), { params: { fillupId: id(5) } })).data.fillupId).toBe(id(5));
    expect((await editService(5, { cost: 2 })).data.cost).toBe(2);
  });

  it('updates more records than one transaction holds', async () => {
    // None of the 150 has metrics yet, so the first change writes them all
    for (let n = 1; n <= 150; n++) db.put('FILLUPS_TABLE', fillup(n, new Date(Date.UTC(2020, 0, n)).toISOString().slice(0, 10), 1000 + n * 300));
    expect((await edit(1, { notes: 'x' })).status).toBe(200);
    expect(stored(1)[0].notes).toBe('x');
    expect(db.items('FILLUPS_TABLE').filter((f) => f.mpg === 30)).toHaveLength(149);
  });

  it('writes only the records a change affects', async () => {
    for (let n = 1; n <= 9; n++) await add({ date: `2026-01-0${n}`, odometerReading: 1000 + n * 300 });
    db.sent.length = 0;
    const [, second] = (await list()).data;
    await request(fillups, 'PUT', at(`/fillups/${second.fillupId}`), { params: { fillupId: second.fillupId }, body: { odometerReading: 1650 } });
    // The fill-up itself, and the next one (its miles count from this reading)
    expect(db.sent.find((c) => c.constructor.name === 'TransactWriteCommand')!.input.TransactItems).toHaveLength(2);
  });
});

describe('Idempotency-Key', () => {
  const headers = { 'idempotency-key': 'k1' };
  const body = { date: '2026-05-01', odometerReading: 5000 };

  it('creates once when the outcome could not be recorded and the client retries', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-01T12:00:00Z') });
    try {
      failWrites(/^UpdateCommand$/);
      const first = await add(body, { headers });
      expect(first.status).toBe(201);

      db.before = undefined;
      expect((await add(body, { headers })).status).toBe(409); // the first might still be running
      vi.setSystemTime(new Date('2026-05-01T12:01:01Z'));
      const retry = await add(body, { headers });
      expect(retry.status).toBe(201);
      expect(retry.data.fillupId).toBe(first.data.fillupId);
      expect(count()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs again at once after a failure', async () => {
    failWrites(/^TransactWriteCommand$/);
    expect((await add(body, { headers })).status).toBe(500);
    db.before = undefined;
    expect((await add(body, { headers })).status).toBe(201);
    expect(count()).toBe(1);
  });
});

describe('where a fill-up belongs in the history', () => {
  beforeEach(() => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000), fillup(2, '2026-03-01', 2000)));

  it('a forgotten fill-up fits between its neighbours, and the next one is recalculated', async () => {
    const res = await add({ date: '2026-02-01', odometerReading: 1500 });
    expect(res.status).toBe(201);
    expect(res.data).toMatchObject({ milesSinceLastFillup: 500, mpg: 50 });
    expect(stored(2)[0]).toMatchObject({ milesSinceLastFillup: 500, mpg: 50 });
  });

  it.each([
    [{ date: '2026-02-01', odometerReading: 2500 }, 'Odometer reading must be less than the next reading of 2000 (2026-03-01)'],
    [{ date: '2026-02-01', odometerReading: 900 }, 'Odometer reading must be greater than the previous reading of 1000 (2026-01-01)'],
    [{ date: '2026-04-01', odometerReading: 2000 }, 'Odometer reading must be greater than the previous reading of 2000 (2026-03-01)'],
  ])('refuses %o', async (body, error) => {
    expect(await add(body)).toMatchObject({ status: 400, error });
    expect(count()).toBe(2);
  });

  it('checks an edited odometer or date too', async () => {
    expect((await edit(2, { odometerReading: 900 })).status).toBe(400);
    expect((await edit(1, { date: '2026-04-01' })).status).toBe(400);
    expect((await edit(2, { odometerReading: 1800 })).data.mpg).toBe(80);
  });

  it('still lets other fields of an out-of-order record be edited', async () => {
    db.put('FILLUPS_TABLE', fillup(3, '2026-04-01', 500)); // e.g. from an import
    expect((await edit(3, { notes: 'typo in the odometer' })).data).toMatchObject({ mpg: null, notes: 'typo in the odometer' });
  });

  it('orders fill-ups on one day by odometer, whichever was entered first', async () => {
    await add({ date: '2026-04-01', odometerReading: 2600 });
    await add({ date: '2026-04-01', odometerReading: 2300 });
    expect((await list()).data.map((f: { odometerReading: number }) => f.odometerReading)).toEqual([1000, 2000, 2300, 2600]);
    expect((await list()).data.map((f: { mpg: number }) => f.mpg).slice(2)).toEqual([30, 30]);
  });
});

it('cost per mile covers the whole tank, partial fills included', async () => {
  db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000), fillup(2, '2026-01-10', 1250, { isPartialFill: true, currencySpent: 20, gallonsAdded: 5 }));
  const { data } = await add({ date: '2026-01-20', odometerReading: 1300 });
  expect(data).toMatchObject({ mpg: 20, costPerMile: 0.2 }); // 300 miles, 15 gallons, $60
});

describe('a record stored twice (its key disagrees with its date)', () => {
  const ghost = { ...fillup(1, '2026-01-01', 1000), fillupDateId: `0026-01-01#${id(1)}` };
  beforeEach(() => db.put('FILLUPS_TABLE', ghost, fillup(1, '2026-01-01', 1000), fillup(2, '2026-02-01', 1300)));
  const keys = () => db.items('FILLUPS_TABLE').map((f) => f.fillupDateId);

  it('is listed and counted once', async () => {
    expect((await list()).data).toHaveLength(2);
    const card = await request(analytics, 'POST', at('/summary-card'), { body: { year: 2026 } });
    expect(card.data.totalFuelCost).toBe(80);
  });

  it.each([
    ['editing another fill-up', () => edit(2, { notes: 'x' }), [`2026-01-01#${id(1)}`, `2026-02-01#${id(2)}`]],
    ['changing its date', () => edit(1, { date: '2026-01-05' }), [`2026-01-05#${id(1)}`, `2026-02-01#${id(2)}`]],
    ['deleting it', () => remove(1), [`2026-02-01#${id(2)}`]],
    ['recalculating', () => request(imports, 'POST', at('/recalculate')), [`2026-01-01#${id(1)}`, `2026-02-01#${id(2)}`]],
  ])('%s removes the stale copy', async (_what, change, expected) => {
    expect((await change()).status).toBe(200);
    expect(keys()).toEqual(expected);
  });

  it('without a copy under the right key, the latest edit is moved there', async () => {
    db.delete('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000));
    db.put('FILLUPS_TABLE', { ...ghost, fillupDateId: `0027-01-01#${id(1)}`, notes: 'newer', updatedAt: '2026-03-01T00:00:00.000Z' });
    expect((await edit(2, { notes: 'x' })).status).toBe(200);
    expect(keys()).toEqual([`2026-01-01#${id(1)}`, `2026-02-01#${id(2)}`]);
    expect(stored(1)[0].notes).toBe('newer');
  });
});

it('an edit writes isBusiness=false on a fill-up stored before the field existed (#31)', async () => {
  db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000, { isBusiness: undefined }));
  expect((await edit(1, { notes: 'x' })).data.isBusiness).toBe(false);
  expect(stored(1)[0].isBusiness).toBe(false);
});

describe("a vehicle's photo", () => {
  const photo = (name: string, vehicleId = VEHICLE) => `${OWNER}/${vehicleId}/vehicle-photo/${name}`;
  const editVehicle = (body: object, headers = {}) => request(vehicles, 'PUT', at(''), { body, headers });
  const having = (photoKey: string) => db.put('VEHICLES_TABLE', { ...vehicle, photoKey });

  it.each([
    ['replaced', { photoKey: photo('new.jpg') }, [photo('old.jpg')]],
    ['removed', { photoKey: null }, [photo('old.jpg')]],
    ['sent back unchanged', { photoKey: photo('old.jpg') }, []],
    ['not mentioned', { nickname: 'x' }, []],
  ])('%s', async (_what, body, deleted) => {
    having(photo('old.jpg'));
    expect((await editVehicle(body)).status).toBe(200);
    expect(deletedFiles).toEqual(deleted);
  });

  it('is kept when the change is refused or fails', async () => {
    having(photo('old.jpg'));
    expect((await editVehicle({ photoKey: null }, { 'if-match': '2020-01-01T00:00:00.000Z' })).status).toBe(409);
    failWrites();
    expect((await editVehicle({ photoKey: null })).status).toBe(500);
    expect(deletedFiles).toEqual([]);
  });

  it("that belongs to another vehicle isn't deleted", async () => {
    having(photo('old.jpg', id(9)));
    expect((await editVehicle({ photoKey: null })).status).toBe(200);
    expect(deletedFiles).toEqual([]);
  });
});

describe('import', () => {
  const run = (type: string) => request(imports as Handler, 'POST', at(`/import/${type}`), { params: { type }, body: { s3Key: `${OWNER}/${VEHICLE}/csv-import/${id(1)}-a.csv` } });
  beforeEach(() => {
    csv = ['fuelup_date,gallons,odometer,price', ...Array.from({ length: 60 }, (_, i) => `${new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)},10,${1000 + i * 300},3.5`)].join('\n');
  });

  it('stores every row with its metrics, and updates the existing fill-up after them', async () => {
    db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 19000));
    expect((await run('fuelups')).data).toMatchObject({ totalRows: 60, imported: 60, errors: [] });
    expect(db.items('FILLUPS_TABLE').filter((f) => f.mpg === 30)).toHaveLength(60); // all but the first, plus the existing one
  });

  it('deletes the file once every row is stored', async () => {
    await run('fuelups');
    expect(deletedFiles).toEqual([`${OWNER}/${VEHICLE}/csv-import/${id(1)}-a.csv`]);
  });

  it('counts only the rows that were stored', async () => {
    failWrites(/^BatchWriteCommand$/);
    const { data } = await run('fuelups');
    expect(data.imported).toBe(0);
    expect(data.errors).toHaveLength(3); // one per batch of 25
    expect(count()).toBe(0);
    expect(deletedFiles).toEqual([]);
  });

  it('keeps the rows that could be stored', async () => {
    let batch = 0;
    db.before = (name) => { if (name === 'BatchWriteCommand' && ++batch === 2) throw new Error('throttled'); };
    const { data } = await run('fuelups');
    expect(data).toMatchObject({ imported: 35, errors: ['25 of rows 26-50 (by date) not saved: throttled'] });
    expect(count()).toBe(35);
    // Row 51 follows row 25 now: its metrics must not refer to the missing rows
    expect(db.items('FILLUPS_TABLE')[25].milesSinceLastFillup).toBe(26 * 300);
  });
});
