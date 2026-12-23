/** Test data for one owner with one vehicle, and a way to send a handler a request */
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

export const OWNER = '11111111-aaaa-4bbb-8ccc-222222222222';
export const VEHICLE = '01KHKHBG12P5BK5724XW7X0D30';
export const TS = '2026-01-01T00:00:00.000Z';
/** A valid ULID per number, in order */
export const id = (n: number) => `01KHHJSXNKX2DRMAG1110MH${String(n).padStart(3, '0')}`;

export const vehicle = {
  userId: OWNER, vehicleId: VEHICLE, nickname: 'Daily', make: 'Subaru', model: 'Outback', year: 2019,
  isArchived: false, createdAt: TS, updatedAt: TS,
};

/** A fill-up as stored: 10 gallons for $40, unless overridden */
export function fillup(n: number, date: string, odometerReading: number, over: Record<string, unknown> = {}) {
  return {
    vehicleId: VEHICLE, fillupId: id(n), userId: OWNER, date, odometerReading, currencySpent: 40, gallonsAdded: 10,
    isPartialFill: false, isBusiness: false, createdAt: TS, updatedAt: TS, fillupDateId: `${date}#${id(n)}`, ...over,
  };
}

/** A maintenance record as stored */
export function maintenance(n: number, datePerformed: string, over: Record<string, unknown> = {}) {
  return {
    vehicleId: VEHICLE, recordId: id(n), userId: OWNER, customTypeName: 'Wiper blades', datePerformed, odometerAtService: 1000,
    cost: 25, createdAt: TS, updatedAt: TS, serviceDateId: `${datePerformed}#${id(n)}`, ...over,
  };
}

export type Handler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyResultV2>;

export interface RequestOptions {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
  /** null: not signed in */
  userId?: string | null;
}

/** Send a request as API Gateway would. `path` is the full path; vehicleId is passed in every request. */
export async function request(handler: Handler, method: string, path: string, { params, query, body, headers = {}, userId = OWNER }: RequestOptions = {}) {
  const result = await handler({
    version: '2.0', rawPath: path, headers, isBase64Encoded: false,
    pathParameters: { vehicleId: VEHICLE, ...params }, queryStringParameters: query,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { requestId: 'test', http: { method, path }, ...(userId && { authorizer: { jwt: { claims: { sub: userId } } } }) },
  } as unknown as APIGatewayProxyEventV2) as { statusCode: number; headers: Record<string, string>; body: string };
  const { data, error, code, nextCursor } = JSON.parse(result.body);
  return { status: result.statusCode, headers: result.headers, data, error, code, nextCursor };
}
