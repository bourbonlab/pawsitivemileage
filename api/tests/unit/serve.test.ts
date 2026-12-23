/** serve(): requests are matched, checked and validated from the contract's route table */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { routes, type RouteDefinition } from '@pawsitivemileage/contracts';
import { FakeDynamo } from '../helpers/fake-dynamo';
import { OWNER, TS, VEHICLE, id, request, vehicle, type Handler } from '../helpers/api';

const db = new FakeDynamo();
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
process.env.PHOTOS_BUCKET = 'photos-test';
process.env.EXPORTS_BUCKET = 'exports-test';

const load = async (name: string) => ((await import(`../../src/handlers/${name}.ts`)) as { handler: Handler }).handler;
const user = (isAdmin: boolean) => ({ userId: OWNER, email: 'o@example.com', displayName: 'O', isAdmin, createdAt: TS, updatedAt: TS });

beforeEach(() => {
  db.reset();
  db.put('VEHICLES_TABLE', vehicle);
});

describe('every deployed route', () => {
  // `addRoute(apigwv2.HttpMethod.GET, '/v1/…', 'handlerName')` in the CDK stack
  const stack = readFileSync(new URL('../../../infra/lib/stacks/api-stack.ts', import.meta.url), 'utf8');
  const deployed = [...stack.matchAll(/addRoute\(apigwv2\.HttpMethod\.(\w+),\s*'([^']+)',\s*'(\w+)'/g)]
    .map(([, method, path, lambda]) => ({ method, path, lambda }))
    .filter(({ lambda }) => lambda !== 'meta'); // public, and has no operations to choose from
  const values: Record<string, string> = { vehicleId: VEHICLE, fillupId: id(1), recordId: id(1), shareId: id(1), schemaId: id(1), userId: OWNER, type: 'fuelups' };

  it('covers the route table', () => expect(deployed).toHaveLength(Object.keys(routes).length - 1));

  it.each(deployed)('$method $path is handled by $lambda, and needs a sign-in', async ({ method, path, lambda }) => {
    const handler = await load(lambda);
    const actual = path.replace(/\{(\w+)\}/g, (_, name: string) => values[name]);
    expect((await request(handler, method, actual, { userId: null })).status).toBe(401);

    // Not signed in as an admin, and with no body: enough to see that the route is recognised
    db.before = () => { throw new Error('stop here'); };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { error } = await request(handler, method, actual, { params: values });
    expect(error).not.toBe('Unsupported operation');
  });

  const adminRoutes = (Object.values(routes) as RouteDefinition[]).filter((r) => r.admin);
  it.each(adminRoutes)('$method $path refuses users who are not admins', async ({ method, path }) => {
    db.put('USERS_TABLE', user(false));
    const { lambda } = deployed.find((d) => d.method === method && d.path === path)!;
    const res = await request(await load(lambda), method, path.replace(/\{(\w+)\}/g, (_, name: string) => values[name]), { params: values, body: {} });
    expect(res).toMatchObject({ status: 403, error: 'Admin access required' });
    expect(db.sent.every((c) => c.constructor.name === 'GetCommand')).toBe(true);
  });
});

describe('admin operations', () => {
  it('run for an admin, with a validated body', async () => {
    db.put('USERS_TABLE', user(true));
    const schemas = await load('adminSchemas');
    const created = await request(schemas, 'POST', '/v1/admin/schemas', { body: { name: 'Oil change', description: 'Oil', category: 'engine', defaultMileageInterval: 5000 } });
    expect(created).toMatchObject({ status: 201, data: { name: 'Oil change', defaultMileageInterval: 5000, defaultTimeIntervalDays: null, isActive: true } });
    expect(await request(schemas, 'POST', '/v1/admin/schemas', { body: { name: 'x' } })).toMatchObject({ status: 400 });
    expect((await request(schemas, 'GET', '/v1/admin/schemas')).data).toHaveLength(1);
  });
});

describe('requests', () => {
  const at = `/v1/vehicles/${VEHICLE}/fillups`;

  it('a method the path does not have is a 400', async () => {
    expect(await request(await load('fillupCrud'), 'PATCH', at)).toMatchObject({ status: 400, error: 'Unsupported operation' });
  });

  it('a body that is missing or not JSON is a 400', async () => {
    expect(await request(await load('fillupCrud'), 'POST', at)).toMatchObject({ status: 400, error: 'Invalid or missing request body' });
  });

  it.each(['2026-02-30', '0026-05-01', '05/01/2026'])('%s is not a date', async (date) => {
    const body = { date, currencySpent: 1, gallonsAdded: 1, odometerReading: 1 };
    expect(await request(await load('fillupCrud'), 'POST', at, { body })).toMatchObject({ status: 400, error: 'date must be a valid date (YYYY-MM-DD)' });
    expect(db.items('FILLUPS_TABLE')).toHaveLength(0);
  });

  it('an unexpected failure is a 500 that says nothing about it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.before = () => { throw new Error('secret detail'); };
    expect(await request(await load('fillupCrud'), 'GET', at)).toMatchObject({ status: 500, error: 'An internal error occurred', code: 'INTERNAL_ERROR' });
  });

  it("someone else's vehicle is a 404 and nothing is read from it", async () => {
    const res = await request(await load('fillupCrud'), 'GET', at, { userId: '22222222-aaaa-4bbb-8ccc-222222222222' });
    expect(res).toMatchObject({ status: 404, error: 'Vehicle not found' });
    expect(db.sent.some((c) => c.input.TableName === 'FILLUPS_TABLE')).toBe(false);
  });
});

it('creating a vehicle again with the same Idempotency-Key returns the first one', async () => {
  const vehicles = await load('vehicleCrud');
  const create = () => request(vehicles, 'POST', '/v1/vehicles', { body: { nickname: 'Van', make: 'Ford', model: 'Transit', year: 2020 }, headers: { 'idempotency-key': 'k1' } });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-01T12:00:00Z') });
  try {
    db.before = (name) => { if (name === 'UpdateCommand') throw new Error('lost'); };
    const first = await create();
    db.before = undefined;
    vi.setSystemTime(new Date('2026-05-01T12:01:01Z'));
    expect(await create()).toMatchObject({ status: 201, data: first.data });
    expect(db.items('VEHICLES_TABLE')).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
