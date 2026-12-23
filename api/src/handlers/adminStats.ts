import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { countItems } from '../lib/pagination.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('adminStats', { adminStats });

/**
 * GET /v1/admin/stats
 * Returns platform statistics:
 * - totalUsers: count of all registered users
 * - activeUsers: count of users with at least one fillup in the last 30 days
 * - totalFillups: count of all fillups across the platform
 * - totalVehicles: count of all vehicles across the platform
 * - usageTrends: monthly fillup counts for the last 6 months
 */
async function adminStats({ requestId, log }: ApiRequest<'adminStats'>) {
  const docClient = getDocClient();
  const usersTable = getTableName('USERS_TABLE');
  const vehiclesTable = getTableName('VEHICLES_TABLE');
  const fillupsTable = getTableName('FILLUPS_TABLE');

  // Run aggregate counts in parallel
  const [totalUsers, totalVehicles, totalFillups] = await Promise.all([
    countFromGSI(usersTable, 'GSI1', 'USERS'),
    countFromGSI(vehiclesTable, 'GSI1', 'VEHICLES'),
    countFromGSI(fillupsTable, 'GSI2', 'FILLUPS'),
  ]);

  // Active users: users with fillups in the last 30 days
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const activeUsers = await countActiveUsers(docClient, fillupsTable, since);

  // Usage trends: monthly fillup counts for the last 6 months
  const usageTrends = await getUsageTrends(fillupsTable);

  const stats = {
    totalUsers,
    activeUsers,
    totalFillups,
    totalVehicles,
    usageTrends,
  };

  log.info('Retrieved platform statistics');
  return success(stats, requestId);
}

/** Number of items under one partition of an index */
const countFromGSI = (TableName: string, index: 'GSI1' | 'GSI2', partition: string) => countItems({
  TableName,
  IndexName: index,
  KeyConditionExpression: `${index}PK = :pk`,
  ExpressionAttributeValues: { ':pk': partition },
});

/**
 * Count distinct users who have at least one fillup since the given date.
 * Queries Fillups GSI2 (GSI2PK = "FILLUPS", GSI2SK = date) with a date range filter,
 * then collects distinct userIds.
 */
async function countActiveUsers(
  docClient: ReturnType<typeof getDocClient>,
  fillupsTable: string,
  sinceDate: string,
): Promise<number> {
  const userIds = new Set<string>();
  let lastKey: Record<string, unknown> | undefined;

  do {
    const result = await docClient.send(
      new QueryCommand({
        TableName: fillupsTable,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND GSI2SK >= :since',
        ExpressionAttributeValues: {
          ':pk': 'FILLUPS',
          ':since': sinceDate,
        },
        ProjectionExpression: 'userId',
        ExclusiveStartKey: lastKey,
      }),
    );

    for (const item of result.Items ?? []) {
      if (item.userId) {
        userIds.add(item.userId as string);
      }
    }

    lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastKey);

  return userIds.size;
}

/**
 * Get monthly fillup counts for the last 6 months.
 * Returns an array of { month: "YYYY-MM", count: number } sorted chronologically.
 */
async function getUsageTrends(fillupsTable: string): Promise<Array<{ month: string; count: number }>> {
  // The index is sorted by date (YYYY-MM-DD), so a month is every key starting with YYYY-MM
  const now = new Date();
  const months = [5, 4, 3, 2, 1, 0].map((ago) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ago, 1)).toISOString().slice(0, 7));

  return Promise.all(months.map(async (month) => ({
    month,
    count: await countItems({
      TableName: fillupsTable,
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :month)',
      ExpressionAttributeValues: { ':pk': 'FILLUPS', ':month': month },
    }),
  })));
}
