import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { User } from '@pawsitivemileage/contracts';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { countItems, queryPage } from '../lib/pagination.js';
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
  const vehiclesTable = getTableName('VEHICLES_TABLE');
  const fillupsTable = getTableName('FILLUPS_TABLE');

  const { items: users } = await queryPage<User>({
    TableName: getTableName('USERS_TABLE'),
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'USERS' },
  }, { key: 'GSI1PK', value: 'USERS' }, {});

  // For each user, aggregate vehicle count and fillup count
  const usersWithStats = await Promise.all(
    users.map(async (user) => {
      const [vehicleCount, fillupStats] = await Promise.all([
        countItems({ TableName: vehiclesTable, KeyConditionExpression: 'userId = :uid', ExpressionAttributeValues: { ':uid': user.userId } }),
        countFillups(fillupsTable, user.userId),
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

/** Number of a user's fill-ups and the date of the latest (GSI1: GSI1PK = userId, GSI1SK = date) */
async function countFillups(TableName: string, userId: string): Promise<{ count: number; lastDate: string | null }> {
  const query = { TableName, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :pk', ExpressionAttributeValues: { ':pk': userId } };
  const [count, latest] = await Promise.all([
    countItems(query),
    getDocClient().send(new QueryCommand({ ...query, ScanIndexForward: false, Limit: 1, ProjectionExpression: 'GSI1SK' })),
  ]);
  return { count, lastDate: (latest.Items?.[0]?.GSI1SK as string | undefined) ?? null };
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
