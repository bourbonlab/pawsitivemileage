/**
 * Shared primitives and the response envelope for every /v1 endpoint.
 */
import * as z from 'zod';

/** App-generated IDs (vehicles, fill-ups, maintenance records, shares, schemas) */
export const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).describe('ULID');

/** A user's ID: their Cognito `sub` */
export const UserId = z.guid().describe('Cognito user ID (sub)');

/** Calendar date as stored and returned by the API */
export const IsoDate = z.iso.date().describe('YYYY-MM-DD');

/** Timestamp, e.g. createdAt/updatedAt (UTC, `Date.toISOString()`) */
export const IsoDateTime = z.iso.datetime().describe('ISO 8601 UTC timestamp');

/** Calendar month used in analytics buckets */
export const YearMonth = z.string().regex(/^\d{4}-\d{2}$/).describe('YYYY-MM');

/** A real calendar date, `YYYY-MM-DD`, from 1900 on: 2026-02-30 and a half-typed 0026-01-01 aren't */
function isCalendarDate(value: string): boolean {
  if (!/^(19|[2-9]\d)\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Date accepted in requests. A refinement rather than `z.iso.date()`, so that openapi.json keeps
 * describing a plain string and generated clients don't change type.
 */
export const DateInput = z.string().min(1, { abort: true })
  .refine(isCalendarDate, { params: { mustBe: 'a valid date (YYYY-MM-DD)' } })
  .describe('YYYY-MM-DD');

export const ErrorCode = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Body of every non-2xx response */
export const ErrorResponse = z.object({
  error: z.string().describe('Human-readable message'),
  code: ErrorCode,
  requestId: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/** Body of every 2xx response: `{ data, requestId }` */
export function successEnvelope<T extends z.ZodType>(data: T) {
  return z.object({ data, requestId: z.string() });
}

/** Envelope of a paginated list: `nextCursor` is present when more items remain (#26) */
export function pagedEnvelope<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    requestId: z.string(),
    nextCursor: z.string().optional().describe('Pass as `cursor` to get the next page; absent on the last page'),
  });
}

/** `{ deleted: true }`, returned by DELETE endpoints */
export const Deleted = z.object({ deleted: z.literal(true) });

/**
 * Response objects accept unknown keys, because clients must tolerate fields added within v1.
 * The API itself must not return undeclared fields: `contract-check` fails on any it finds, and
 * `success()` strips DynamoDB storage keys (#20).
 */
export const responseObject = z.looseObject;
