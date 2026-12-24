/** The exports through their handler: what is stored, and that the report is a PDF that opens */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { FakeDynamo } from '../helpers/fake-dynamo';
import { VEHICLE, fillup, maintenance, request, vehicle } from '../helpers/api';

const db = new FakeDynamo();
const uploads: Array<{ Key: string; Body: string | Uint8Array; ContentType: string }> = [];
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  return {
    ...actual,
    S3Client: class extends actual.S3Client {
      constructor() { super({ region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }); }
      async send(cmd: { input: never }) { uploads.push(cmd.input); return {} as never; }
    },
  };
});
process.env.EXPORTS_BUCKET = 'exports-test';
const { handler } = await import('../../src/handlers/exportData');

const at = (path: string) => `/v1/vehicles/${VEHICLE}/export/${path}`;
const report = (body: object = {}) => request(handler, 'POST', at('pdf'), { body });
const filename = (url: string) => new URL(url).searchParams.get('response-content-disposition');

beforeEach(() => {
  db.reset();
  db.put('VEHICLES_TABLE', vehicle);
  uploads.length = 0;
});

describe('report', () => {
  it('is a one-page PDF, with the figures in the response', async () => {
    db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000), fillup(2, '2026-03-01', 1300, { mpg: 30 }));
    db.put('MAINTENANCE_TABLE', maintenance(1, '2026-02-01'));
    const { status, data } = await report({ startDate: '2026-01-01', endDate: '2026-12-31' });
    expect(status).toBe(200);
    expect(data).toMatchObject({ fuelSummary: { totalSpent: 80, fillupCount: 2, averageMpg: 30 }, maintenanceSummary: { totalCost: 25 } });
    expect(filename(data.downloadUrl)).toBe('attachment; filename="daily-report.pdf"');
    expect(uploads[0]).toMatchObject({ ContentType: 'application/pdf', Key: expect.stringMatching(/\.pdf$/) });
    const pdf = await PDFDocument.load(uploads[0].Body);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toBe('Daily - vehicle report');
  });

  it.each([
    ['no records', () => {}],
    ['one fill-up', () => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000, { mpg: 30 }))],
    ['a free fill-up', () => db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000, { currencySpent: 0 }))],
    ['a name the font has no characters for', () => db.put('VEHICLES_TABLE', { ...vehicle, nickname: '🐕 Собака 犬' })],
    ['a very long name', () => db.put('VEHICLES_TABLE', { ...vehicle, nickname: 'W'.repeat(100) })],
  ])('works with %s', async (_what, given) => {
    given();
    expect((await report()).status).toBe(200);
    expect((await PDFDocument.load(uploads[0].Body)).getPageCount()).toBe(1);
  });
});

it('CSV exports download under the vehicle name', async () => {
  db.put('VEHICLES_TABLE', { ...vehicle, nickname: 'Kyle\'s "Big" Truck' });
  db.put('FILLUPS_TABLE', fillup(1, '2026-01-01', 1000));
  const { data } = await request(handler, 'GET', at('fillups'));
  expect(data.recordCount).toBe(1);
  expect(filename(data.downloadUrl)).toBe('attachment; filename="kyle-s-big-truck-fillups.csv"');
  expect(uploads[0].Body).toContain('2026-01-01,40,10,1000');
});
