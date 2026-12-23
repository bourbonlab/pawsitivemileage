import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getDocClient, getTableName } from '../lib/dynamo.js';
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
    countFromGSI(docClient, usersTable, 'GSI1', 'USERS'),
    countFromGSI(docClient, vehiclesTable, 'GSI1', 'VEHICLES'),
    countFromGSI(docClient, fillupsTable, 'GSI2', 'FILLUPS'),
  ]);

  // Active users: users with fillups in the last 30 days
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const thirtyDaysAgoISO = thirtyDaysAgo.toISOString();

  const activeUsers = await countActiveUsers(docClient, fillupsTable, thirtyDaysAgoISO);

  // Usage trends: monthly fillup counts for the last 6 months
  const usageTrends = await getUsageTrends(docClient, fillupsTable);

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

/**
 * Count all items in a GSI by partition key value using Select: 'COUNT'.
 * Handles pagination to get the full count.
 */
async function countFromGSI(
  docClient: ReturnType<typeof getDocClient>,
  tableName: string,
  indexName: string,
  pkValue: string,
): Promise<number> {
  let total = 0;
  let lastKey: Record<string, unknown> | undefined;

  do {
    const pkAttr = indexName === 'GSI2' ? 'GSI2PK' : 'GSI1PK';
    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: indexName,
        KeyConditionExpression: `${pkAttr} = :pk`,
        ExpressionAttributeValues: { ':pk': pkValue },
        Select: 'COUNT',
        ExclusiveStartKey: lastKey,
      }),
    );

    total += result.Count ?? 0;
    lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastKey);

  return total;
}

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
async function getUsageTrends(
  docClient: ReturnType<typeof getDocClient>,
  fillupsTable: string,
): Promise<Array<{ month: string; count: number }>> {
  const now = new Date();
  const months: Array<{ month: string; start: string; end: string }> = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const monthLabel = `${year}-${month}`;

    const nextMonth = new Date(year, d.getMonth() + 1, 1);
    months.push({
      month: monthLabel,
      start: d.toISOString(),
      end: nextMonth.toISOString(),
    });
  }

  // Query each month's count in parallel
  const trends = await Promise.all(
    months.map(async ({ month, start, end }) => {
      let count = 0;
      let lastKey: Record<string, unknown> | undefined;

      do {
        const result = await docClient.send(
          new QueryCommand({
            TableName: fillupsTable,
            IndexName: 'GSI2',
            KeyConditionExpression: 'GSI2PK = :pk AND GSI2SK BETWEEN :start AND :end',
            ExpressionAttributeValues: {
              ':pk': 'FILLUPS',
              ':start': start,
              ':end': end,
            },
            Select: 'COUNT',
            ExclusiveStartKey: lastKey,
          }),
        );

        count += result.Count ?? 0;
        lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
      } while (lastKey);

      return { month, count };
    }),
  );

  return trends;
}
