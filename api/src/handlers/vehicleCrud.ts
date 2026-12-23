import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Vehicle } from '@pawsitivemileage/contracts';
import { getUserEmail, getSharedPermission } from '../lib/authSharing.js';
import { CONFLICT_MESSAGE, checkIfMatch, ifMatchCondition, isConditionFailure } from '../lib/concurrency.js';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { success } from '../lib/response.js';
import { photoKeyFieldError } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('vehicleCrud', {
  listVehicles, createVehicle, getVehicle, updateVehicle, archiveVehicle,
});

/**
 * GET /v1/vehicles
 * List vehicles for the authenticated user, filtered by status (active/archived).
 * Default: active vehicles only.
 */
async function listVehicles({ query, userId, requestId, log }: ApiRequest<'listVehicles'>) {
  const status = query.status ?? 'active';
  log.info(`Listing vehicles with status=${status}`);

  const tableName = getTableName('VEHICLES_TABLE');
  const docClient = getDocClient();

  const result = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'userId = :userId',
      ExpressionAttributeValues: { ':userId': userId },
    }),
  );

  let vehicles = (result.Items ?? []) as Vehicle[];

  if (status === 'active') {
    vehicles = vehicles.filter((v) => !v.isArchived);
  } else if (status === 'archived') {
    vehicles = vehicles.filter((v) => v.isArchived);
  }

  return success(vehicles, requestId);
}

/**
 * POST /v1/vehicles
 * Create a new vehicle. Required: nickname, make, model, year.
 */
async function createVehicle({ body, newId: vehicleId, userId, requestId, log }: ApiRequest<'createVehicle'>) {
  // The vehicle doesn't exist yet, so accept any vehicle segment under the caller's own prefix
  const photoKeyError = photoKeyFieldError('photoKey', body.photoKey, undefined, userId, null, 'vehicle-photo');
  if (photoKeyError) {
    throw new Failure('VALIDATION_ERROR', photoKeyError);
  }

  const now = new Date().toISOString();

  const vehicle: Vehicle = {
    ...body,
    userId,
    vehicleId,
    isArchived: false,
    createdAt: now,
    updatedAt: now,
  };

  const tableName = getTableName('VEHICLES_TABLE');
  const docClient = getDocClient();

  try {
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...vehicle,
          GSI1PK: 'VEHICLES',
          GSI1SK: now,
        },
        ConditionExpression: 'attribute_not_exists(vehicleId)',
      }),
    );
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    // A retry of a request that did create it: answer with the vehicle as it is now
    const { Item } = await docClient.send(new GetCommand({ TableName: tableName, Key: { userId, vehicleId } }));
    return success(Item as Vehicle, requestId, 201);
  }

  log.info(`Created vehicle ${vehicleId}`);
  return success(vehicle, requestId, 201);
}


/**
 * GET /v1/vehicles/{vehicleId}
 * Get a single vehicle by userId + vehicleId composite key.
 * Falls back to shared access if the caller doesn't own the vehicle.
 */
async function getVehicle({ params: { vehicleId }, userId, requestId, log }: ApiRequest<'getVehicle'>) {
  const tableName = getTableName('VEHICLES_TABLE');
  const docClient = getDocClient();

  // Try direct ownership first
  const result = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { userId, vehicleId },
    }),
  );

  if (result.Item) {
    log.info(`Retrieved vehicle ${vehicleId}`);
    return success(result.Item as Vehicle, requestId);
  }

  // Not the owner — check shared access
  const email = await getUserEmail(userId);
  if (email) {
    const sharedPermission = await getSharedPermission(email, vehicleId);
    if (sharedPermission) {
      // Find the owner's userId from the sharing table and fetch the vehicle
      const sharingTable = getTableName('SHARING_TABLE');
      const shareResult = await docClient.send(
        new QueryCommand({
          TableName: sharingTable,
          IndexName: 'GSI1',
          KeyConditionExpression: 'GSI1PK = :email AND GSI1SK = :vehicleId',
          ExpressionAttributeValues: {
            ':email': email,
            ':vehicleId': vehicleId,
          },
          Limit: 1,
        }),
      );

      const shareItem = shareResult.Items?.[0];
      if (shareItem?.ownerUserId) {
        const ownerResult = await docClient.send(
          new GetCommand({
            TableName: tableName,
            Key: { userId: shareItem.ownerUserId as string, vehicleId },
          }),
        );

        if (ownerResult.Item) {
          log.info(`Retrieved shared vehicle ${vehicleId}`);
          return success(ownerResult.Item as Vehicle, requestId);
        }
      }
    }
  }

  throw new Failure('NOT_FOUND', 'Vehicle not found');
}

/**
 * PUT /v1/vehicles/{vehicleId}
 * Update vehicle fields. Preserves userId, vehicleId, createdAt, and isArchived.
 */
async function updateVehicle({ event, params: { vehicleId }, body, userId, requestId, log }: ApiRequest<'updateVehicle'>) {
  // Verify vehicle exists and belongs to user
  const tableName = getTableName('VEHICLES_TABLE');
  const docClient = getDocClient();

  const existing = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { userId, vehicleId },
    }),
  );

  if (!existing.Item) {
    throw new Failure('NOT_FOUND', 'Vehicle not found');
  }

  const photoKeyError = photoKeyFieldError('photoKey', body.photoKey, existing.Item.photoKey as string | undefined, userId, vehicleId, 'vehicle-photo');
  if (photoKeyError) {
    throw new Failure('VALIDATION_ERROR', photoKeyError);
  }

  // Build update expression from allowed fields
  const allowedFields = [
    'nickname', 'make', 'model', 'year', 'trim', 'color',
    'vin', 'licensePlate', 'tankSize', 'fuelType', 'photoKey',
  ] as const;

  const updates: string[] = [];
  const expressionNames: Record<string, string> = {};
  const expressionValues: Record<string, unknown> = {};

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      updates.push(`#${field} = :${field}`);
      expressionNames[`#${field}`] = field;
      expressionValues[`:${field}`] = body[field];
    }
  }

  if (updates.length === 0) {
    throw new Failure('VALIDATION_ERROR', 'No valid fields to update');
  }

  const now = new Date().toISOString();
  updates.push('#updatedAt = :updatedAt');
  expressionNames['#updatedAt'] = 'updatedAt';
  expressionValues[':updatedAt'] = now;

  // If-Match (#25): refuse to overwrite a newer version, atomically
  const stale = checkIfMatch(event, existing.Item.updatedAt, requestId);
  if (stale) return stale;
  const condition = ifMatchCondition(event);

  let result;
  try {
    result = await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { userId, vehicleId },
        UpdateExpression: `SET ${updates.join(', ')}`,
        ConditionExpression: condition.ConditionExpression,
        ExpressionAttributeNames: { ...expressionNames, ...condition.names },
        ExpressionAttributeValues: { ...expressionValues, ...condition.values },
        ReturnValues: 'ALL_NEW',
      }),
    );
  } catch (err) {
    if (isConditionFailure(err)) throw new Failure('CONFLICT', CONFLICT_MESSAGE);
    throw err;
  }

  log.info(`Updated vehicle ${vehicleId}`);
  return success(result.Attributes as Vehicle, requestId);
}

/**
 * PATCH /v1/vehicles/{vehicleId}/archive
 * Archive or unarchive a vehicle. Body: { "isArchived": true/false }
 * Does not delete associated fillup or maintenance data.
 */
async function archiveVehicle({ event, params: { vehicleId }, body, userId, requestId, log }: ApiRequest<'archiveVehicle'>) {
  const tableName = getTableName('VEHICLES_TABLE');
  const docClient = getDocClient();

  // Verify vehicle exists and belongs to user
  const existing = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { userId, vehicleId },
    }),
  );

  if (!existing.Item) {
    throw new Failure('NOT_FOUND', 'Vehicle not found');
  }

  // If-Match (#25): refuse to overwrite a newer version, atomically
  const stale = checkIfMatch(event, existing.Item.updatedAt, requestId);
  if (stale) return stale;
  const condition = ifMatchCondition(event);

  const now = new Date().toISOString();

  let result;
  try {
    result = await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { userId, vehicleId },
        UpdateExpression: 'SET #isArchived = :isArchived, #updatedAt = :updatedAt',
        ConditionExpression: condition.ConditionExpression,
        ExpressionAttributeNames: {
          '#isArchived': 'isArchived',
          '#updatedAt': 'updatedAt',
          ...condition.names,
        },
        ExpressionAttributeValues: {
          ':isArchived': body.isArchived,
          ':updatedAt': now,
          ...condition.values,
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
  } catch (err) {
    if (isConditionFailure(err)) throw new Failure('CONFLICT', CONFLICT_MESSAGE);
    throw err;
  }

  const action = body.isArchived ? 'Archived' : 'Unarchived';
  log.info(`${action} vehicle ${vehicleId}`);
  return success(result.Attributes as Vehicle, requestId);
}
