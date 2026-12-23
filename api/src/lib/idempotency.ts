/**
 * Idempotency-Key support for create requests (#24). A client that retries a POST after a
 * timeout gets the original response back instead of creating a duplicate.
 *
 * - Keys are scoped per user ("{userId}#{key}") and kept for 24 hours (DynamoDB TTL).
 * - A pending record is written with a conditional put before the work starts, so two concurrent
 *   requests with the same key can't both create.
 * - Same key + same request (method, path, body) → the stored response, with
 *   `Idempotent-Replayed: true`. Same key + different request → 409. Still in flight → 409.
 * - Each key is given the ID for the record it creates, and keeps it across retries. A create
 *   that finds its ID already stored returns that record, so running a request again is safe.
 * - Only successes are stored. After an error the next retry runs again at once; if the function
 *   died without saying how it ended, a retry can take over after LEASE_SECONDS.
 * - Requests without the header behave exactly as before.
 */
import { createHash } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ulid } from 'ulid';
import { getDocClient, getTableName } from './dynamo.js';
import { createLogger } from './logger.js';
import { error } from './response.js';

const TTL_SECONDS = 24 * 60 * 60;
/** Longer than any request can run (Lambda timeout: 30 s), so whoever held the key has stopped */
const LEASE_SECONDS = 60;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;

const logger = createLogger('idempotency');
const isConditionFailure = (err: unknown) => (err as Error)?.name === 'ConditionalCheckFailedException';

type StructuredResult = { statusCode: number; headers?: Record<string, string | number | boolean>; body?: string };

interface IdempotencyRecord {
  id: string;
  requestHash: string;
  state: 'pending' | 'completed';
  /** ID for the record this request creates, the same on every attempt */
  resourceId?: string;
  /** Epoch seconds until which the request running it holds the key; 0 once it has failed */
  leaseUntil?: number;
  /** Epoch seconds. DynamoDB removes expired records late, so it's also checked here. */
  expiresAt?: number;
  statusCode?: number;
  body?: string;
}

/** API Gateway v2 lowercases header names */
export function idempotencyKey(event: APIGatewayProxyEventV2): string | undefined {
  return event.headers?.['idempotency-key'];
}

export function requestHash(event: APIGatewayProxyEventV2): string {
  return createHash('sha256')
    .update(`${event.requestContext?.http?.method}\n${event.rawPath}\n${event.body ?? ''}`)
    .digest('hex');
}

export async function withIdempotency(
  event: APIGatewayProxyEventV2,
  userId: string,
  requestId: string,
  handle: (resourceId: string) => Promise<APIGatewayProxyResultV2>,
): Promise<APIGatewayProxyResultV2> {
  const key = idempotencyKey(event);
  if (key === undefined) return handle(ulid());
  if (!KEY_PATTERN.test(key)) {
    return error('VALIDATION_ERROR', 'Idempotency-Key must be 1-255 characters of letters, digits, "-" or "_"', requestId);
  }

  const docClient = getDocClient();
  const TableName = getTableName('IDEMPOTENCY_TABLE');
  const id = `${userId}#${key}`;
  const hash = requestHash(event);

  const now = Math.floor(Date.now() / 1000);
  const lease = { state: 'pending', leaseUntil: now + LEASE_SECONDS };
  let resourceId = ulid();

  try {
    await docClient.send(new PutCommand({
      TableName,
      Item: { id, requestHash: hash, ...lease, resourceId, createdAt: new Date().toISOString(), expiresAt: now + TTL_SECONDS },
      ConditionExpression: 'attribute_not_exists(id) OR expiresAt < :now',
      ExpressionAttributeValues: { ':now': now },
    }));
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const { Item } = await docClient.send(new GetCommand({ TableName, Key: { id }, ConsistentRead: true }));
    const existing = Item as IdempotencyRecord | undefined;
    const inProgress = () => error('CONFLICT', 'A request with this Idempotency-Key is still in progress', requestId);
    if (!existing) return inProgress(); // removed between the two calls: the next retry starts afresh
    if (existing.requestHash !== hash) {
      return error('CONFLICT', 'Idempotency-Key was already used for a different request', requestId);
    }
    if (existing.state === 'completed' && existing.statusCode !== undefined) {
      return {
        statusCode: existing.statusCode,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
        body: existing.body,
      };
    }
    // Without a resourceId (stored before these existed) running it again could create a duplicate
    if (!existing.resourceId || (existing.leaseUntil ?? 0) > now) return inProgress();
    // The earlier attempt failed or died: take over, unless another retry just did
    resourceId = existing.resourceId;
    try {
      await docClient.send(new UpdateCommand({
        TableName,
        Key: { id },
        UpdateExpression: 'SET leaseUntil = :until',
        ConditionExpression: 'leaseUntil = :seen',
        ExpressionAttributeValues: { ':until': lease.leaseUntil, ':seen': existing.leaseUntil },
      }));
    } catch (takeoverErr) {
      if (isConditionFailure(takeoverErr)) return inProgress();
      throw takeoverErr;
    }
  }

  /**
   * Record how the attempt ended. The outcome is already decided, so failing to record it must not
   * change the response: a retry then waits for the lease and finds the record by its ID.
   */
  const record = async (update: Pick<UpdateCommand['input'], 'UpdateExpression' | 'ExpressionAttributeNames' | 'ExpressionAttributeValues'>) => {
    try {
      await docClient.send(new UpdateCommand({ TableName, Key: { id }, ...update }));
    } catch (err) {
      logger.error('Could not record the outcome of an idempotent request', requestId, userId, err);
    }
  };
  const release = () => record({ UpdateExpression: 'SET leaseUntil = :zero', ExpressionAttributeValues: { ':zero': 0 } });

  let result: StructuredResult;
  try {
    result = await handle(resourceId) as StructuredResult;
  } catch (err) {
    await release();
    throw err;
  }

  if (result.statusCode >= 400) {
    await release();
  } else {
    await record({
      UpdateExpression: 'SET #state = :completed, statusCode = :status, body = :body',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':completed': 'completed', ':status': result.statusCode, ':body': result.body ?? '' },
    });
  }
  return result;
}
