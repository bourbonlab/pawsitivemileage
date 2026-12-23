import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { FakeDynamo } from '../helpers/fake-dynamo';

const db = new FakeDynamo();
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));

const { withIdempotency } = await import('../../src/lib/idempotency');

const event = (key?: string, body = '{"gallonsAdded":12.3}'): APIGatewayProxyEventV2 => ({
  rawPath: '/v1/vehicles/V/fillups', body, headers: key === undefined ? {} : { 'idempotency-key': key },
  requestContext: { http: { method: 'POST' } },
}) as unknown as APIGatewayProxyEventV2;

const created = (id: string) => ({ statusCode: 201, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { fillupId: id }, requestId: 'r' }) });
const status = (r: unknown) => (r as { statusCode: number }).statusCode;
const json = (r: unknown) => JSON.parse((r as { body: string }).body);

beforeEach(() => db.reset());
afterEach(() => { vi.useRealTimers(); });

describe('withIdempotency', () => {
  it('passes straight through without the header', async () => {
    const handle = vi.fn(async () => created('F1'));
    expect(status(await withIdempotency(event(), 'u1', 'r', handle))).toBe(201);
    expect(handle).toHaveBeenCalledOnce();
    expect(db.sent).toHaveLength(0);
  });

  it('rejects malformed keys without running the request', async () => {
    const handle = vi.fn(async () => created('F1'));
    const res = await withIdempotency(event('has spaces!'), 'u1', 'r', handle);
    expect(status(res)).toBe(400);
    expect(json(res).code).toBe('VALIDATION_ERROR');
    expect(handle).not.toHaveBeenCalled();
  });

  it('replays the original response for a retry, without creating again', async () => {
    const handle = vi.fn(async () => created(`F${handle.mock.calls.length}`));
    const first = await withIdempotency(event('k1'), 'u1', 'r', handle);
    const retry = await withIdempotency(event('k1'), 'u1', 'r', handle);
    expect(handle).toHaveBeenCalledOnce();
    expect(status(retry)).toBe(201);
    expect(json(retry)).toEqual(json(first));
    expect((retry as { headers: Record<string, string> }).headers['Idempotent-Replayed']).toBe('true');
  });

  it('refuses to reuse a key for a different request', async () => {
    await withIdempotency(event('k1'), 'u1', 'r', async () => created('F1'));
    const res = await withIdempotency(event('k1', '{"gallonsAdded":99}'), 'u1', 'r', async () => created('F2'));
    expect(status(res)).toBe(409);
    expect(json(res).error).toMatch(/different request/);
  });

  it('answers 409 while the first request is still in flight (no double create)', async () => {
    let release!: () => void;
    const slow = vi.fn(() => new Promise<ReturnType<typeof created>>((resolve) => { release = () => resolve(created('F1')); }));
    const inFlight = withIdempotency(event('k1'), 'u1', 'r', slow);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    const concurrent = await withIdempotency(event('k1'), 'u1', 'r', async () => created('F2'));
    expect(status(concurrent)).toBe(409);
    expect(json(concurrent).error).toMatch(/still in progress/);
    release();
    expect(status(await inFlight)).toBe(201);
  });

  it('lets a retry run again after a server error or a thrown error', async () => {
    const failing = vi.fn(async () => ({ statusCode: 500, body: '{}' }));
    await withIdempotency(event('k1'), 'u1', 'r', failing);
    expect(status(await withIdempotency(event('k1'), 'u1', 'r', async () => created('F1')))).toBe(201);

    await expect(withIdempotency(event('k2'), 'u1', 'r', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(status(await withIdempotency(event('k2'), 'u1', 'r', async () => created('F2')))).toBe(201);
  });

  it("doesn't store client errors: a retry runs again, and may succeed now", async () => {
    const refused = vi.fn(async () => ({ statusCode: 400, body: '{"error":"Odometer reading must be greater than the previous reading"}' }));
    expect(status(await withIdempotency(event('k1'), 'u1', 'r', refused))).toBe(400);
    expect(status(await withIdempotency(event('k1'), 'u1', 'r', async () => created('F1')))).toBe(201);
  });

  it('gives every attempt the same record ID', async () => {
    const ids: string[] = [];
    await expect(withIdempotency(event('k1'), 'u1', 'r', async (id) => { ids.push(id); throw new Error('boom'); })).rejects.toThrow();
    await withIdempotency(event('k1'), 'u1', 'r', async (id) => { ids.push(id); return created(id); });
    expect(ids[0]).toMatch(/^[0-9A-Z]{26}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  describe('when the first attempt never said how it ended', () => {
    /** Runs a request whose outcome isn't recorded, as when the function is killed */
    const lost = async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-01T12:00:00Z') });
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      db.before = (name) => { if (name === 'UpdateCommand') throw new Error('lost'); };
      const response = await withIdempotency(event('k1'), 'u1', 'r', async (id) => created(id));
      db.before = undefined;
      return response;
    };

    it('still answers the client', async () => expect(status(await lost())).toBe(201));

    it('lets one retry take over after a minute, with the same record ID', async () => {
      const first = await lost();
      expect(status(await withIdempotency(event('k1'), 'u1', 'r', async (id) => created(id)))).toBe(409);
      vi.setSystemTime(new Date('2026-05-01T12:01:01Z'));
      const [a, b] = await Promise.all([1, 2].map(() => withIdempotency(event('k1'), 'u1', 'r', async (id) => created(id))));
      expect([status(a), status(b)].sort()).toEqual([201, 409]);
      expect(json(status(a) === 201 ? a : b)).toEqual(json(first));
    });

    it("starts afresh after 24 hours, even if DynamoDB hasn't removed the record yet", async () => {
      const first = await lost();
      vi.setSystemTime(new Date('2026-05-02T12:00:01Z'));
      const again = await withIdempotency(event('k1'), 'u1', 'r', async (id) => created(id));
      expect(status(again)).toBe(201);
      expect(json(again)).not.toEqual(json(first));
    });
  });

  it('scopes keys per user', async () => {
    const handle = vi.fn(async () => created('F'));
    await withIdempotency(event('same'), 'u1', 'r', handle);
    await withIdempotency(event('same'), 'u2', 'r', handle);
    expect(handle).toHaveBeenCalledTimes(2);
  });
});
