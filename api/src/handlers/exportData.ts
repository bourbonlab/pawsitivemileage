import { ulid } from 'ulid';
import { fillups as fillupRecords } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import { success } from '../lib/response.js';
import { uploadObject, getPresignedDownloadUrl } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';
import { inPeriod, monthlySpending, periodTotals, type Period } from '../lib/totals.js';
import { requireVehicle } from '../lib/vehicleAccess.js';

export const handler = serve('exportData', { exportFillups, exportMaintenance, exportReport });


// ── Helpers ──────────────────────────────────────────────────────────────────

/** Fill-ups in the range (inclusive), oldest first */
async function fetchFillups(vehicleId: string, range: Period) {
  return (await fillupRecords.all(vehicleId)).filter((f) => inPeriod(f.date, range));
}

/** Maintenance records in the range (inclusive), oldest first */
async function fetchMaintenance(vehicleId: string, range: Period) {
  return (await maintenanceRecords.all(vehicleId)).filter((m) => inPeriod(m.datePerformed, range));
}

// ── CSV Helpers ──────────────────────────────────────────────────────────────

/**
 * Escape a CSV field value. Wraps in double quotes if the value contains
 * commas, double quotes, or newlines. Internal double quotes are doubled.
 */
function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  // Text that a spreadsheet would run as a formula. Numbers can't be one, so -5 stays -5.
  const sanitized = typeof value === 'string' && /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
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
  await requireVehicle(userId, vehicleId, 'read');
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
  await requireVehicle(userId, vehicleId, 'read');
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
  const { vehicle } = await requireVehicle(userId, vehicleId, 'read');
  log.info('Generating PDF report data');

  const [history, services] = await Promise.all([fillupRecords.all(vehicleId), maintenanceRecords.all(vehicleId)]);
  const fillups = history.filter((f) => inPeriod(f.date, range));
  const totals = periodTotals(history, services, range);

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
      totalSpent: totals.fuelCost,
      totalGallons: totals.gallons,
      averageMpg: totals.averageMpg,
      totalMiles: totals.miles,
      fillupCount: totals.fillupCount,
    },
    maintenanceSummary: {
      totalCost: totals.maintenanceCost,
      recordCount: totals.maintenanceCount,
    },
    charts: {
      mpgOverTime: fillups.flatMap(({ date, mpg }) => (mpg == null ? [] : { date, mpg })),
      monthlySpending: monthlySpending(fillups),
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
