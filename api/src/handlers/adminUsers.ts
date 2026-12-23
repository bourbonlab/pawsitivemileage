import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { User } from '@pawsitivemileage/contracts';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('adminUsers', { adminListUsers, adminSetAdmin });

/**
 * GET /v1/admin/users
 * List all users with vehicle count, fillup count, and last active date.
 * Uses GSI1 on Users table (GSI1PK = "USERS", GSI1SK = createdAt) for listing.
 * For each user, queries Vehicles table by userId to count vehicles,
 * and Fillups table GSI1 (GSI1PK = userId) to count fillups.
 */
async function adminListUsers({ requestId, log }: ApiRequest<'adminListUsers'>) {
  const docClient = getDocClient();
  const usersTable = getTableName('USERS_TABLE');
  const vehiclesTable = getTableName('VEHICLES_TABLE');
  const fillupsTable = getTableName('FILLUPS_TABLE');

  // Query all users via GSI1
  const usersResult = await docClient.send(
    new QueryCommand({
      TableName: usersTable,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'USERS' },
    }),
  );

  const users = (usersResult.Items ?? []) as (User & { GSI1PK?: string; GSI1SK?: string })[];

  // For each user, aggregate vehicle count and fillup count
  const usersWithStats = await Promise.all(
    users.map(async (user) => {
      const [vehicleCount, fillupStats] = await Promise.all([
        countVehicles(docClient, vehiclesTable, user.userId),
        countFillupsAndLastActive(docClient, fillupsTable, user.userId),
      ]);

      return {
        userId: user.userId,
        email: user.email,
        displayName: user.displayName,
        isAdmin: user.isAdmin,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        vehicleCount,
        fillupCount: fillupStats.count,
        lastActive: fillupStats.lastDate ?? user.updatedAt,
      };
    }),
  );

  log.info(`Listed ${usersWithStats.length} users with stats`);
  return success(usersWithStats, requestId);
}

/**
 * Count vehicles for a user by querying the Vehicles table (PK = userId).
 */
async function countVehicles(
  docClient: ReturnType<typeof getDocClient>,
  tableName: string,
  targetUserId: string,
): Promise<number> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'userId = :uid',
      ExpressionAttributeValues: { ':uid': targetUserId },
      Select: 'COUNT',
    }),
  );

  return result.Count ?? 0;
}

/**
 * Count fillups and find the most recent fillup date for a user.
 * Uses Fillups GSI1 (GSI1PK = userId, GSI1SK = date).
 */
async function countFillupsAndLastActive(
  docClient: ReturnType<typeof getDocClient>,
  tableName: string,
  targetUserId: string,
): Promise<{ count: number; lastDate: string | null }> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': targetUserId },
      Select: 'COUNT',
    }),
  );

  const count = result.Count ?? 0;

  // Get the most recent fillup date by querying in reverse
  if (count === 0) {
    return { count, lastDate: null };
  }

  const lastResult = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': targetUserId },
      ScanIndexForward: false,
      Limit: 1,
      ProjectionExpression: 'GSI1SK',
    }),
  );

  const lastDate = (lastResult.Items?.[0]?.GSI1SK as string) ?? null;
  return { count, lastDate };
}

/**
 * PATCH /v1/admin/users/{userId}/admin
 * Set or remove the admin flag on a user. Body: { "isAdmin": true/false }
 */
async function adminSetAdmin({ params: { userId: targetUserId }, body, requestId, log }: ApiRequest<'adminSetAdmin'>) {
  const tableName = getTableName('USERS_TABLE');
  const docClient = getDocClient();

  // Verify target user exists
  const existing = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { userId: targetUserId },
    }),
  );

  if (!existing.Item) {
    throw new Failure('NOT_FOUND', 'User not found');
  }

  const now = new Date().toISOString();

  const result = await docClient.send(
    new UpdateCommand({
      TableName: tableName,
      Key: { userId: targetUserId },
      UpdateExpression: 'SET #isAdmin = :isAdmin, #updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#isAdmin': 'isAdmin',
        '#updatedAt': 'updatedAt',
      },
      ExpressionAttributeValues: {
        ':isAdmin': body.isAdmin,
        ':updatedAt': now,
      },
      ReturnValues: 'ALL_NEW',
    }),
  );

  const action = body.isAdmin ? 'Granted' : 'Revoked';
  log.info(`${action} admin flag for user ${targetUserId}`);
  return success(result.Attributes as User, requestId);
}
