import { BatchGetCommand, GetCommand, PutCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import type { Share, SharedVehicle } from '@pawsitivemileage/contracts';
import { getUserEmail } from '../lib/authSharing.js';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('sharingCrud', {
  listSharedVehicles, shareVehicle, listShares, unshareVehicle,
});

/**
 * Verify that the vehicle belongs to the authenticated user.
 */
async function verifyVehicleOwnership(userId: string, vehicleId: string): Promise<boolean> {
  const docClient = getDocClient();
  const tableName = getTableName('VEHICLES_TABLE');

  const result = await docClient.send(new GetCommand({
    TableName: tableName,
    Key: { userId, vehicleId },
    ProjectionExpression: 'vehicleId',
  }));

  return !!result.Item;
}

/**
 * GET /v1/vehicles/shared
 * List all vehicles shared with the current user.
 * Looks up the caller's email, queries GSI1 for share records,
 * batch-fetches vehicles, filters out archived ones, and attaches owner display names.
 */
async function listSharedVehicles({ userId, requestId, log }: ApiRequest<'listSharedVehicles'>) {
  const email = await getUserEmail(userId);
  if (!email) {
    // User has no email in the Users table — no shares possible
    return success([], requestId);
  }

  const docClient = getDocClient();
  const sharingTable = getTableName('SHARING_TABLE');

  // Query GSI1 for all share records where this email is the shared user
  const sharesResult = await docClient.send(new QueryCommand({
    TableName: sharingTable,
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :email',
    ExpressionAttributeValues: {
      ':email': email,
    },
  }));

  const shareItems = sharesResult.Items ?? [];
  if (shareItems.length === 0) {
    return success([], requestId);
  }

  // Batch-get vehicles from the Vehicles table
  // Each share has ownerUserId + vehicleId — those are the PK/SK of the Vehicles table
  const vehiclesTable = getTableName('VEHICLES_TABLE');
  const vehicleKeys = shareItems.map(item => ({
    userId: item.ownerUserId as string,
    vehicleId: item.vehicleId as string,
  }));

  // BatchGetCommand supports up to 100 keys per request
  const BATCH_SIZE = 100;
  const vehicleMap = new Map<string, Record<string, unknown>>();

  for (let i = 0; i < vehicleKeys.length; i += BATCH_SIZE) {
    const batch = vehicleKeys.slice(i, i + BATCH_SIZE);
    const batchResult = await docClient.send(new BatchGetCommand({
      RequestItems: {
        [vehiclesTable]: {
          Keys: batch,
          ProjectionExpression: 'vehicleId, userId, nickname, make, model, #yr, photoKey, isArchived',
          ExpressionAttributeNames: { '#yr': 'year' },
        },
      },
    }));

    const responses = batchResult.Responses?.[vehiclesTable] ?? [];
    for (const vehicle of responses) {
      vehicleMap.set(vehicle.vehicleId as string, vehicle);
    }
  }

  // Collect unique owner userIds for display name lookup
  const ownerIds = new Set<string>();
  for (const item of shareItems) {
    const vehicle = vehicleMap.get(item.vehicleId as string);
    if (vehicle && !vehicle.isArchived) {
      ownerIds.add(item.ownerUserId as string);
    }
  }

  // Batch-get owner display names from Users table
  const usersTable = getTableName('USERS_TABLE');
  const ownerNameMap = new Map<string, string>();

  if (ownerIds.size > 0) {
    const ownerKeys = Array.from(ownerIds).map(id => ({ userId: id }));

    for (let i = 0; i < ownerKeys.length; i += BATCH_SIZE) {
      const batch = ownerKeys.slice(i, i + BATCH_SIZE);
      const batchResult = await docClient.send(new BatchGetCommand({
        RequestItems: {
          [usersTable]: {
            Keys: batch,
            ProjectionExpression: 'userId, displayName',
          },
        },
      }));

      const responses = batchResult.Responses?.[usersTable] ?? [];
      for (const user of responses) {
        ownerNameMap.set(user.userId as string, (user.displayName as string) ?? 'Unknown');
      }
    }
  }

  // Build the SharedVehicle response array
  const sharedVehicles: SharedVehicle[] = [];

  for (const item of shareItems) {
    const vehicle = vehicleMap.get(item.vehicleId as string);

    // Skip if vehicle not found or is archived
    if (!vehicle || vehicle.isArchived) {
      continue;
    }

    sharedVehicles.push({
      vehicle: {
        vehicleId: vehicle.vehicleId as string,
        nickname: vehicle.nickname as string,
        make: vehicle.make as string,
        model: vehicle.model as string,
        year: vehicle.year as number,
        ...(vehicle.photoKey ? { photoKey: vehicle.photoKey as string } : {}),
      },
      ownerDisplayName: ownerNameMap.get(item.ownerUserId as string) ?? 'Unknown',
      permission: item.permission as Share['permission'],
      shareId: item.shareId as string,
    });
  }

  log.info(`Found ${sharedVehicles.length} shared vehicles for user`);

  return success(sharedVehicles, requestId);
}

/**
 * POST /v1/vehicles/{vehicleId}/sharing
 * Create a new share or update an existing one (upsert by vehicleId + email).
 */
async function shareVehicle({ params: { vehicleId }, body, newId, userId, requestId, log }: ApiRequest<'shareVehicle'>) {
  const { permission } = body;
  const email = body.email.toLowerCase();

  // Reject self-sharing
  const ownerEmail = await getUserEmail(userId);
  if (ownerEmail && ownerEmail === email) {
    throw new Failure('VALIDATION_ERROR', 'Cannot share a vehicle with yourself');
  }

  // Verify caller owns the vehicle
  const isOwner = await verifyVehicleOwnership(userId, vehicleId);
  if (!isOwner) {
    throw new Failure('FORBIDDEN', 'You do not own this vehicle');
  }

  const docClient = getDocClient();
  const tableName = getTableName('SHARING_TABLE');
  const now = new Date().toISOString();
  const sortKey = `${vehicleId}#${email}`;

  // Check for existing share (upsert)
  const existing = await docClient.send(new GetCommand({
    TableName: tableName,
    Key: { ownerUserId: userId, vehicleEmailKey: sortKey },
  }));

  let record: Share;

  if (existing.Item) {
    // Update existing share's permission
    record = {
      shareId: existing.Item.shareId as string,
      ownerUserId: userId,
      sharedEmail: email,
      vehicleId,
      permission,
      createdAt: existing.Item.createdAt as string,
      updatedAt: now,
    };
    log.info(`Updating existing share ${record.shareId} for ${email}`);
  } else {
    // Create new share
    record = {
      shareId: newId,
      ownerUserId: userId,
      sharedEmail: email,
      vehicleId,
      permission,
      createdAt: now,
      updatedAt: now,
    };
    log.info(`Creating new share ${record.shareId} for ${email}`);
  }

  await docClient.send(new PutCommand({
    TableName: tableName,
    Item: {
      ownerUserId: record.ownerUserId,
      vehicleEmailKey: sortKey,
      shareId: record.shareId,
      sharedEmail: record.sharedEmail,
      vehicleId: record.vehicleId,
      permission: record.permission,
      GSI1PK: email,
      GSI1SK: vehicleId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    },
  }));

  return success(record, requestId, existing.Item ? 200 : 201);
}


/**
 * GET /v1/vehicles/{vehicleId}/sharing
 * List all shares for a vehicle (owner only).
 */
async function listShares({ params: { vehicleId }, userId, requestId }: ApiRequest<'listShares'>) {
  // Verify caller owns the vehicle
  const isOwner = await verifyVehicleOwnership(userId, vehicleId);
  if (!isOwner) {
    throw new Failure('FORBIDDEN', 'You do not own this vehicle');
  }

  const docClient = getDocClient();
  const tableName = getTableName('SHARING_TABLE');

  const result = await docClient.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'ownerUserId = :userId AND begins_with(vehicleEmailKey, :prefix)',
    ExpressionAttributeValues: {
      ':userId': userId,
      ':prefix': `${vehicleId}#`,
    },
  }));

  const shares: Share[] = (result.Items ?? []).map(item => ({
    shareId: item.shareId as string,
    ownerUserId: item.ownerUserId as string,
    sharedEmail: item.sharedEmail as string,
    vehicleId: item.vehicleId as string,
    permission: item.permission as Share['permission'],
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
  }));

  return success(shares, requestId);
}

/**
 * DELETE /v1/vehicles/{vehicleId}/sharing/{shareId}
 * Revoke a share by shareId (owner only).
 */
async function unshareVehicle({ params: { vehicleId, shareId }, userId, requestId, log }: ApiRequest<'unshareVehicle'>) {
  // Verify caller owns the vehicle
  const isOwner = await verifyVehicleOwnership(userId, vehicleId);
  if (!isOwner) {
    throw new Failure('FORBIDDEN', 'You do not own this vehicle');
  }

  const docClient = getDocClient();
  const tableName = getTableName('SHARING_TABLE');

  // Query all shares for this vehicle to find the one with matching shareId
  const result = await docClient.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'ownerUserId = :userId AND begins_with(vehicleEmailKey, :prefix)',
    ExpressionAttributeValues: {
      ':userId': userId,
      ':prefix': `${vehicleId}#`,
    },
  }));

  const targetItem = (result.Items ?? []).find(item => item.shareId === shareId);
  if (!targetItem) {
    throw new Failure('NOT_FOUND', 'Share not found');
  }

  // Delete using the actual PK/SK from the found item
  await docClient.send(new DeleteCommand({
    TableName: tableName,
    Key: {
      ownerUserId: targetItem.ownerUserId as string,
      vehicleEmailKey: targetItem.vehicleEmailKey as string,
    },
  }));

  log.info(`Deleted share ${shareId} for vehicle ${vehicleId}`);

  return success({ deleted: true }, requestId);
}
