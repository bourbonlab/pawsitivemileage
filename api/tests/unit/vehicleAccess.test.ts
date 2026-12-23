/** Every vehicle route, as the owner, as each kind of shared user, and as a stranger */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeDynamo } from '../helpers/fake-dynamo';
import { OWNER, TS, VEHICLE, fillup, id, maintenance, request, vehicle, type Handler } from '../helpers/api';

const db = new FakeDynamo();
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
vi.mock('../../src/lib/s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/s3')>()),
  uploadObject: async () => {},
  getPresignedDownloadUrl: async () => 'https://files.test/export',
  getPresignedUploadUrl: async () => 'https://files.test/upload',
}));
vi.mock('@aws-sdk/client-s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class { async send() { return { ContentLength: 60, Body: { transformToString: async () => 'service_date,odometer,price,sub_service_types\n2026-05-01,5000,10,tires' } }; } },
}));
process.env.PHOTOS_BUCKET = 'photos-test';
process.env.EXPORTS_BUCKET = 'exports-test';

const GUEST = '22222222-aaaa-4bbb-8ccc-222222222222';
const PERMISSIONS = ['readonly', 'fuel', 'maintenance', 'full'] as const;
const at = `/v1/vehicles/${VEHICLE}`;
const upload = (uploadType: string) => ({ uploadType, vehicleId: VEHICLE, filename: 'a.jpg', contentType: uploadType === 'csv-import' ? 'text/csv' : 'image/jpeg', fileSize: 10 });
const F = { fillupId: id(1) };
const M = { recordId: id(1) };

type Case = [action: string, lambda: string, method: string, path: string, params?: Record<string, string>, body?: unknown];
const routes: Record<'read' | 'edit' | 'import' | 'manage', Case[]> = {
  read: [
    ['get the vehicle', 'vehicleCrud', 'GET', at],
    ['list fill-ups', 'fillupCrud', 'GET', `${at}/fillups`],
    ['get a fill-up', 'fillupCrud', 'GET', `${at}/fillups/${id(1)}`, F],
    ['list maintenance', 'maintenanceCrud', 'GET', `${at}/maintenance`],
    ['reminders', 'maintenanceCrud', 'GET', `${at}/maintenance/reminders`],
    ['maintenance types', 'maintenanceCrud', 'GET', `${at}/maintenance/schemas`],
    ['analytics', 'analytics', 'GET', `${at}/analytics`],
    ['year over year', 'analytics', 'GET', `${at}/analytics/yoy`],
    ['summary card', 'analytics', 'POST', `${at}/summary-card`, {}, { year: 2026 }],
    ['export fill-ups', 'exportData', 'GET', `${at}/export/fillups`],
    ['export maintenance', 'exportData', 'GET', `${at}/export/maintenance`],
    ['export a report', 'exportData', 'POST', `${at}/export/pdf`],
  ],
  edit: [
    ['add a fill-up', 'fillupCrud', 'POST', `${at}/fillups`, {}, { date: '2026-05-01', currencySpent: 40, gallonsAdded: 10, odometerReading: 5000 }],
    ['edit a fill-up', 'fillupCrud', 'PUT', `${at}/fillups/${id(1)}`, F, { notes: 'x' }],
    ['delete a fill-up', 'fillupCrud', 'DELETE', `${at}/fillups/${id(1)}`, F],
    ['add maintenance', 'maintenanceCrud', 'POST', `${at}/maintenance`, {}, { customTypeName: 'Tires', datePerformed: '2026-05-01', odometerAtService: 5000, cost: 1 }],
    ['edit maintenance', 'maintenanceCrud', 'PUT', `${at}/maintenance/${id(1)}`, M, { notes: 'x' }],
    ['delete maintenance', 'maintenanceCrud', 'DELETE', `${at}/maintenance/${id(1)}`, M],
    ['upload a receipt', 'presignUrl', 'POST', '/v1/upload/presign', {}, upload('receipt-photo')],
  ],
  import: [
    ['import a CSV', 'importData', 'POST', `${at}/import/maintenance`, { type: 'maintenance' }, { s3Key: `${OWNER}/${VEHICLE}/csv-import/${id(1)}-a.csv` }],
    ['recalculate', 'importData', 'POST', `${at}/recalculate`],
    ['upload a CSV', 'presignUrl', 'POST', '/v1/upload/presign', {}, upload('csv-import')],
  ],
  manage: [
    ['edit the vehicle', 'vehicleCrud', 'PUT', at, {}, { nickname: 'x' }],
    ['archive the vehicle', 'vehicleCrud', 'PATCH', `${at}/archive`, {}, { isArchived: true }],
    ['list its shares', 'sharingCrud', 'GET', `${at}/sharing`],
    ['share it', 'sharingCrud', 'POST', `${at}/sharing`, {}, { email: 'third@example.com', permission: 'full' }],
    ['revoke a share', 'sharingCrud', 'DELETE', `${at}/sharing/${id(9)}`, { shareId: id(9) }],
    ['upload a vehicle photo', 'presignUrl', 'POST', '/v1/upload/presign', {}, upload('vehicle-photo')],
  ],
};
const ALLOWED: Record<keyof typeof routes, readonly string[]> = { read: PERMISSIONS, edit: ['fuel', 'maintenance', 'full'], import: ['full'], manage: [] };
const everyCase = (Object.keys(routes) as Array<keyof typeof routes>).flatMap((kind) => routes[kind].map((c) => ({ kind, name: c[0], route: c })));

const send = async ([, lambda, method, path, params, body]: Case, userId: string) => {
  const { handler } = (await import(`../../src/handlers/${lambda}.ts`)) as { handler: Handler };
  return request(handler, method, path, { params, body, userId });
};
const share = (permission: string, over = {}) => db.put('SHARING_TABLE', {
  ownerUserId: OWNER, vehicleEmailKey: `${VEHICLE}#guest@example.com`, shareId: id(9), sharedEmail: 'guest@example.com', vehicleId: VEHICLE,
  permission, GSI1PK: 'guest@example.com', GSI1SK: VEHICLE, createdAt: TS, updatedAt: TS, ...over,
});
/** Everything stored, to see that a refused request changed nothing */
const snapshot = () => JSON.stringify(['VEHICLES_TABLE', 'FILLUPS_TABLE', 'MAINTENANCE_TABLE', 'SHARING_TABLE'].map((t) => db.items(t)));

beforeEach(() => {
  db.reset();
  db.put('VEHICLES_TABLE', vehicle);
  db.put('USERS_TABLE', { userId: OWNER, email: 'owner@example.com' }, { userId: GUEST, email: ' Guest@Example.com ' });
  db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000));
  db.put('MAINTENANCE_TABLE', maintenance(1, '2026-01-01'));
});

describe.each(everyCase)('$name', ({ kind, route }) => {
  it('the owner may', async () => {
    share('readonly');
    expect((await send(route, OWNER)).status).toBeLessThan(300);
  });

  it.each(PERMISSIONS)('a %s share', async (permission) => {
    share(permission);
    const before = snapshot();
    const res = await send(route, GUEST);
    if (ALLOWED[kind].includes(permission)) {
      expect(res.status).toBeLessThan(300);
    } else {
      expect(res).toMatchObject({ status: 403, code: 'FORBIDDEN' });
      expect(snapshot()).toBe(before);
    }
  });

  it("a stranger can't tell that the vehicle exists", async () => {
    const before = snapshot();
    expect(await send(route, GUEST)).toMatchObject({ status: 404, error: 'Vehicle not found' });
    expect(snapshot()).toBe(before);
  });
});

it('covers every route under /v1/vehicles/{vehicleId}, and uploads', async () => {
  const { routes: table } = await import('@pawsitivemileage/contracts');
  const expected = Object.values(table).filter((r) => r.path.startsWith('/v1/vehicles/{vehicleId}')).length + 3; // three upload types
  expect(everyCase).toHaveLength(expected);
});

it('records a shared user adds belong to the owner', async () => {
  share('fuel');
  await send(routes.edit[0], GUEST);
  expect(db.items('FILLUPS_TABLE').map((f) => f.userId)).toEqual([OWNER, OWNER]);
});

it("a share of a vehicle that's gone, or for another vehicle, gives nothing", async () => {
  share('full');
  db.delete('VEHICLES_TABLE', vehicle);
  expect((await send(routes.read[1], GUEST)).status).toBe(404);
  db.put('VEHICLES_TABLE', vehicle);
  db.delete('SHARING_TABLE', { ownerUserId: OWNER, vehicleEmailKey: `${VEHICLE}#guest@example.com` });
  share('full', { vehicleId: id(5), vehicleEmailKey: `${id(5)}#guest@example.com`, GSI1SK: id(5) });
  expect((await send(routes.read[1], GUEST)).status).toBe(404);
});
