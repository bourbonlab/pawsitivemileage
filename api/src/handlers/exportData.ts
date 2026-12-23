import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Vehicle } from '@pawsitivemileage/contracts';
import { ulid } from 'ulid';
import { getUserEmail, getSharedPermission } from '../lib/authSharing.js';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { fillups as fillupRecords } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import { success } from '../lib/response.js';
import { uploadObject, getPresignedDownloadUrl } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('exportData', { exportFillups, exportMaintenance, exportReport });


// ── Helpers ──────────────────────────────────────────────────────────────────

/** Any access to the vehicle is enough to export its records */
async function requireVehicle(userId: string, vehicleId: string): Promise<Vehicle> {
  const vehicle = await getVehicle(userId, vehicleId);
  if (!vehicle) throw new Failure('NOT_FOUND', 'Vehicle not found');
  return vehicle;
}

async function getVehicle(userId: string, vehicleId: string): Promise<Vehicle | null> {
  const docClient = getDocClient();
  const tableName = getTableName('VEHICLES_TABLE');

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

interface Range {
  startDate?: string | null;
  endDate?: string | null;
}

/** Fill-ups in the range (inclusive), oldest first */
async function fetchFillups(vehicleId: string, range: Range) {
  return (await fillupRecords.all(vehicleId)).filter((f) => inRange(f.date, range));
}

/** Maintenance records in the range (inclusive), oldest first */
async function fetchMaintenance(vehicleId: string, range: Range) {
  return (await maintenanceRecords.all(vehicleId)).filter((m) => inRange(m.datePerformed, range));
}

const inRange = (date: string, { startDate, endDate }: Range) => (!startDate || date >= startDate) && (!endDate || date <= endDate);


// ── CSV Helpers ──────────────────────────────────────────────────────────────

/**
 * Escape a CSV field value. Wraps in double quotes if the value contains
 * commas, double quotes, or newlines. Internal double quotes are doubled.
 */
function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  const sanitized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (sanitized.includes(',') || sanitized.includes('"') || sanitized.includes('\n') || sanitized.includes('\r')) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

function buildCsvRow(values: unknown[]): string {
  return values.map(escapeCsvField).join(',');
}

function getExportsBucket(): string {
  const name = process.env.EXPORTS_BUCKET;
  if (!name) throw new Error('Missing environment variable: EXPORTS_BUCKET');
  return name;
}


// ── Export Fillups CSV ───────────────────────────────────────────────────────

const FILLUP_CSV_HEADERS = [
  'date', 'currencySpent', 'gallonsAdded', 'odometerReading', 'isPartialFill', 'isBusiness',
  'pricePerGallon', 'milesSinceLastFillup', 'mpg', 'costPerMile',
  'daysSinceLastFillup', 'stationName', 'address', 'notes',
];

async function exportFillups({ params: { vehicleId }, query: range, userId, requestId, log }: ApiRequest<'exportFillups'>) {
  await requireVehicle(userId, vehicleId);
  log.info('Exporting fillups CSV');

  const fillups = await fetchFillups(vehicleId, range);

  const rows = [buildCsvRow(FILLUP_CSV_HEADERS)];
  for (const f of fillups) {
    rows.push(buildCsvRow([
      f.date, f.currencySpent, f.gallonsAdded, f.odometerReading, f.isPartialFill, f.isBusiness ?? false,
      f.pricePerGallon, f.milesSinceLastFillup, f.mpg, f.costPerMile,
      f.daysSinceLastFillup, f.stationName ?? '', f.address ?? '', f.notes ?? '',
    ]));
  }

  const csv = rows.join('\n');
  const bucket = getExportsBucket();
  const key = `exports/${userId}/${vehicleId}/fillups-${ulid()}.csv`;

  await uploadObject(bucket, key, csv, 'text/csv');
  const downloadUrl = await getPresignedDownloadUrl(bucket, key);

  return success({ downloadUrl, recordCount: fillups.length }, requestId);
}


// ── Export Maintenance CSV ───────────────────────────────────────────────────

const MAINTENANCE_CSV_HEADERS = [
  'datePerformed', 'schemaName', 'customTypeName', 'odometerAtService',
  'cost', 'location', 'notes',
];

async function exportMaintenance({ params: { vehicleId }, query: range, userId, requestId, log }: ApiRequest<'exportMaintenance'>) {
  await requireVehicle(userId, vehicleId);
  log.info('Exporting maintenance CSV');

  const records = await fetchMaintenance(vehicleId, range);

  const rows = [buildCsvRow(MAINTENANCE_CSV_HEADERS)];
  for (const m of records) {
    rows.push(buildCsvRow([
      m.datePerformed, m.schemaName ?? '', m.customTypeName ?? '',
      m.odometerAtService, m.cost, m.location ?? '', m.notes ?? '',
    ]));
  }

  const csv = rows.join('\n');
  const bucket = getExportsBucket();
  const key = `exports/${userId}/${vehicleId}/maintenance-${ulid()}.csv`;

  await uploadObject(bucket, key, csv, 'text/csv');
  const downloadUrl = await getPresignedDownloadUrl(bucket, key);

  return success({ downloadUrl, recordCount: records.length }, requestId);
}


// ── Export PDF Report ────────────────────────────────────────────────────────

async function exportReport({ params: { vehicleId }, body: range, userId, requestId, log }: ApiRequest<'exportReport'>) {
  const vehicle = await requireVehicle(userId, vehicleId);
  log.info('Generating PDF report data');

  const [fillups, maintenance] = await Promise.all([
    fetchFillups(vehicleId, range),
    fetchMaintenance(vehicleId, range),
  ]);

  // Fuel summary
  const totalFuelSpent = fillups.reduce((sum, f) => sum + f.currencySpent, 0);
  const totalGallons = fillups.reduce((sum, f) => sum + f.gallonsAdded, 0);
  const mpgValues = fillups.filter((f) => f.mpg !== null && f.mpg !== undefined).map((f) => f.mpg as number);
  const averageMpg = mpgValues.length > 0
    ? mpgValues.reduce((sum, v) => sum + v, 0) / mpgValues.length
    : null;

  let totalMiles = 0;
  if (fillups.length >= 2) {
    const odometers = fillups.map((f) => f.odometerReading);
    totalMiles = Math.max(...odometers) - Math.min(...odometers);
  }

  // Maintenance summary
  const totalMaintenanceCost = maintenance.reduce((sum, m) => sum + m.cost, 0);

  // Monthly spending breakdown
  const monthlySpending = new Map<string, number>();
  for (const f of fillups) {
    const month = f.date.slice(0, 7);
    monthlySpending.set(month, (monthlySpending.get(month) ?? 0) + f.currencySpent);
  }

  // MPG over time for chart data
  const mpgOverTime = fillups
    .filter((f) => f.mpg !== null && f.mpg !== undefined)
    .map((f) => ({ date: f.date, mpg: f.mpg as number }));

  const reportData = {
    vehicle: {
      nickname: vehicle.nickname,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
    },
    dateRange: {
      startDate: range.startDate ?? (fillups.length > 0 ? fillups[0].date : null),
      endDate: range.endDate ?? (fillups.length > 0 ? fillups[fillups.length - 1].date : null),
    },
    fuelSummary: {
      totalSpent: Math.round(totalFuelSpent * 100) / 100,
      totalGallons: Math.round(totalGallons * 100) / 100,
      averageMpg: averageMpg !== null ? Math.round(averageMpg * 100) / 100 : null,
      totalMiles,
      fillupCount: fillups.length,
    },
    maintenanceSummary: {
      totalCost: Math.round(totalMaintenanceCost * 100) / 100,
      recordCount: maintenance.length,
    },
    charts: {
      mpgOverTime,
      monthlySpending: Array.from(monthlySpending.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, totalSpent]) => ({ month, totalSpent: Math.round(totalSpent * 100) / 100 })),
    },
    note: 'PDF rendering is handled client-side. Use this structured data to generate the PDF report.',
  };

  // Store the report JSON in S3 as well for later retrieval
  const bucket = getExportsBucket();
  const key = `exports/${userId}/${vehicleId}/report-${ulid()}.json`;
  await uploadObject(bucket, key, JSON.stringify(reportData), 'application/json');
  const downloadUrl = await getPresignedDownloadUrl(bucket, key);

  return success({ ...reportData, downloadUrl }, requestId);
}
