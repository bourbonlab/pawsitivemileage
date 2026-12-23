import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Fillup, MaintenanceRecord, Vehicle } from '@pawsitivemileage/contracts';
import { getUserEmail, getSharedPermission } from '../lib/authSharing.js';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { fillups as fillupRecords } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('analytics', { getAnalytics, getYearOverYear, getSummaryCard });


// ── Helpers ──────────────────────────────────────────────────────────────────

/** Any access to the vehicle is enough to read its analytics */
async function requireVehicle(userId: string, vehicleId: string): Promise<void> {
  if (!(await getVehicle(userId, vehicleId))) throw new Failure('NOT_FOUND', 'Vehicle not found');
}

async function getVehicle(userId: string, vehicleId: string): Promise<Vehicle | null> {
  const docClient = getDocClient();
  const tableName = getTableName('VEHICLES_TABLE');

  // Try direct ownership first
  const result = await docClient.send(new GetCommand({
    TableName: tableName,
    Key: { userId, vehicleId },
  }));

  if (result.Item) {
    return result.Item as Vehicle;
  }

  // Not the owner — check shared access
  const email = await getUserEmail(userId);
  if (!email) return null;

  const sharedPermission = await getSharedPermission(email, vehicleId);
  if (!sharedPermission) return null;

  // Find the owner's userId from the sharing table
  const sharingTable = getTableName('SHARING_TABLE');
  const shareResult = await docClient.send(new QueryCommand({
    TableName: sharingTable,
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :email AND GSI1SK = :vehicleId',
    ExpressionAttributeValues: {
      ':email': email,
      ':vehicleId': vehicleId,
    },
    Limit: 1,
  }));

  const shareItem = shareResult.Items?.[0];
  if (!shareItem?.ownerUserId) return null;

  const ownerResult = await docClient.send(new GetCommand({
    TableName: tableName,
    Key: { userId: shareItem.ownerUserId as string, vehicleId },
  }));

  return (ownerResult.Item as Vehicle) ?? null;
}

function toYearMonth(dateStr: string): string {
  return dateStr.slice(0, 7); // "YYYY-MM"
}

function toYear(dateStr: string): string {
  return dateStr.slice(0, 4); // "YYYY"
}


// ── GET /v1/vehicles/{vehicleId}/analytics ───────────────────────────────────

async function getAnalytics({ params: { vehicleId }, userId, requestId, log }: ApiRequest<'getAnalytics'>) {
  await requireVehicle(userId, vehicleId);
  log.info('Fetching analytics dashboard');

  const fillups = await fillupRecords.all(vehicleId);

  // MPG over time — only fillups with non-null mpg
  const mpgOverTime = fillups
    .filter((f) => f.mpg !== null && f.mpg !== undefined)
    .map((f) => ({ date: f.date, mpg: f.mpg as number }));

  // Monthly spending — group by YYYY-MM, sum currencySpent
  const spendingMap = new Map<string, number>();
  for (const f of fillups) {
    const month = toYearMonth(f.date);
    spendingMap.set(month, (spendingMap.get(month) ?? 0) + f.currencySpent);
  }
  const monthlySpending = Array.from(spendingMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, totalSpent]) => ({ month, totalSpent: Math.round(totalSpent * 100) / 100 }));

  // Cost per mile trend — only fillups with non-null costPerMile
  const costPerMileTrend = fillups
    .filter((f) => f.costPerMile !== null && f.costPerMile !== undefined)
    .map((f) => ({ date: f.date, costPerMile: f.costPerMile as number }));

  // Miles per month — compute from odometer differences within each month
  const milesMap = new Map<string, { minOdo: number; maxOdo: number }>();
  for (const f of fillups) {
    const month = toYearMonth(f.date);
    const existing = milesMap.get(month);
    if (!existing) {
      milesMap.set(month, { minOdo: f.odometerReading, maxOdo: f.odometerReading });
    } else {
      existing.minOdo = Math.min(existing.minOdo, f.odometerReading);
      existing.maxOdo = Math.max(existing.maxOdo, f.odometerReading);
    }
  }
  const milesPerMonth = Array.from(milesMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, { minOdo, maxOdo }]) => ({ month, miles: maxOdo - minOdo }));

  // Fillup frequency — count per month
  const freqMap = new Map<string, number>();
  for (const f of fillups) {
    const month = toYearMonth(f.date);
    freqMap.set(month, (freqMap.get(month) ?? 0) + 1);
  }
  const fillupFrequency = Array.from(freqMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, count]) => ({ month, count }));

  // Price per gallon trend — only fillups with non-null pricePerGallon
  const pricePerGallonTrend = fillups
    .filter((f) => f.pricePerGallon !== null && f.pricePerGallon !== undefined)
    .map((f) => ({ date: f.date, pricePerGallon: f.pricePerGallon as number }));

  return success({
    mpgOverTime,
    monthlySpending,
    costPerMileTrend,
    pricePerGallonTrend,
    milesPerMonth,
    fillupFrequency,
  }, requestId);
}


// ── GET /v1/vehicles/{vehicleId}/analytics/yoy ───────────────────────────────

interface YearSummary {
  year: string;
  totalSpent: number;
  totalGallons: number;
  averageMpg: number | null;
  totalMiles: number;
  maintenanceCost: number;
  trends: {
    totalSpent: 'up' | 'down' | 'flat';
    totalGallons: 'up' | 'down' | 'flat';
    averageMpg: 'up' | 'down' | 'flat';
    totalMiles: 'up' | 'down' | 'flat';
    maintenanceCost: 'up' | 'down' | 'flat';
  };
}

function trendIndicator(current: number, previous: number): 'up' | 'down' | 'flat' {
  if (current > previous) return 'up';
  if (current < previous) return 'down';
  return 'flat';
}

async function getYearOverYear({ params: { vehicleId }, userId, requestId, log }: ApiRequest<'getYearOverYear'>) {
  await requireVehicle(userId, vehicleId);
  log.info('Fetching year-over-year analytics');

  const [fillups, maintenance] = await Promise.all([
    fillupRecords.all(vehicleId),
    maintenanceRecords.all(vehicleId),
  ]);

  // Group fillups by year
  const fillupsByYear = new Map<string, Fillup[]>();
  for (const f of fillups) {
    const year = toYear(f.date);
    const arr = fillupsByYear.get(year) ?? [];
    arr.push(f);
    fillupsByYear.set(year, arr);
  }

  // Group maintenance by year
  const maintByYear = new Map<string, MaintenanceRecord[]>();
  for (const m of maintenance) {
    const year = toYear(m.datePerformed);
    const arr = maintByYear.get(year) ?? [];
    arr.push(m);
    maintByYear.set(year, arr);
  }

  // Collect all years
  const allYears = new Set([...fillupsByYear.keys(), ...maintByYear.keys()]);
  const sortedYears = Array.from(allYears).sort();

  // Build per-year summaries
  const rawSummaries = sortedYears.map((year) => {
    const yFillups = fillupsByYear.get(year) ?? [];
    const yMaint = maintByYear.get(year) ?? [];

    const totalSpent = yFillups.reduce((sum, f) => sum + f.currencySpent, 0);
    const totalGallons = yFillups.reduce((sum, f) => sum + f.gallonsAdded, 0);

    const mpgValues = yFillups.filter((f) => f.mpg !== null && f.mpg !== undefined).map((f) => f.mpg as number);
    const averageMpg = mpgValues.length > 0
      ? mpgValues.reduce((sum, v) => sum + v, 0) / mpgValues.length
      : null;

    // Total miles: max odometer - min odometer for the year
    let totalMiles = 0;
    if (yFillups.length >= 2) {
      const odometers = yFillups.map((f) => f.odometerReading);
      totalMiles = Math.max(...odometers) - Math.min(...odometers);
    }

    const maintenanceCost = yMaint.reduce((sum, m) => sum + m.cost, 0);

    return {
      year,
      totalSpent: Math.round(totalSpent * 100) / 100,
      totalGallons: Math.round(totalGallons * 100) / 100,
      averageMpg: averageMpg !== null ? Math.round(averageMpg * 100) / 100 : null,
      totalMiles,
      maintenanceCost: Math.round(maintenanceCost * 100) / 100,
    };
  });

  // Add trend indicators (compare to previous year)
  const summaries: YearSummary[] = rawSummaries.map((current, idx) => {
    if (idx === 0) {
      return {
        ...current,
        trends: {
          totalSpent: 'flat' as const,
          totalGallons: 'flat' as const,
          averageMpg: 'flat' as const,
          totalMiles: 'flat' as const,
          maintenanceCost: 'flat' as const,
        },
      };
    }

    const prev = rawSummaries[idx - 1];
    return {
      ...current,
      trends: {
        totalSpent: trendIndicator(current.totalSpent, prev.totalSpent),
        totalGallons: trendIndicator(current.totalGallons, prev.totalGallons),
        averageMpg: trendIndicator(current.averageMpg ?? 0, prev.averageMpg ?? 0),
        totalMiles: trendIndicator(current.totalMiles, prev.totalMiles),
        maintenanceCost: trendIndicator(current.maintenanceCost, prev.maintenanceCost),
      },
    };
  });

  return success({ summaries }, requestId);
}


// ── POST /v1/vehicles/{vehicleId}/summary-card ───────────────────────────────

async function getSummaryCard({ params: { vehicleId }, body, userId, requestId, log }: ApiRequest<'getSummaryCard'>) {
  await requireVehicle(userId, vehicleId);
  const year = String(body.year);
  log.info(`Generating summary card for year ${year}`);

  const [fillups, maintenance] = await Promise.all([
    fillupRecords.all(vehicleId),
    maintenanceRecords.all(vehicleId),
  ]);

  // Filter to the requested year
  const yearFillups = fillups.filter((f) => toYear(f.date) === year);
  const yearMaint = maintenance.filter((m) => toYear(m.datePerformed) === year);

  // Total miles: max odometer - min odometer for the year
  let totalMiles = 0;
  if (yearFillups.length >= 2) {
    const odometers = yearFillups.map((f) => f.odometerReading);
    totalMiles = Math.max(...odometers) - Math.min(...odometers);
  }

  const totalFuelCost = yearFillups.reduce((sum, f) => sum + f.currencySpent, 0);

  const mpgValues = yearFillups
    .filter((f) => f.mpg !== null && f.mpg !== undefined)
    .map((f) => f.mpg as number);
  const averageMpg = mpgValues.length > 0
    ? mpgValues.reduce((sum, v) => sum + v, 0) / mpgValues.length
    : null;

  const fillupCount = yearFillups.length;
  const totalMaintenanceCost = yearMaint.reduce((sum, m) => sum + m.cost, 0);

  return success({
    year: Number(year),
    totalMiles,
    totalFuelCost: Math.round(totalFuelCost * 100) / 100,
    averageMpg: averageMpg !== null ? Math.round(averageMpg * 100) / 100 : null,
    fillupCount,
    totalMaintenanceCost: Math.round(totalMaintenanceCost * 100) / 100,
  }, requestId);
}
