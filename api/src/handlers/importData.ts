import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ImportResult } from '@pawsitivemileage/contracts';
import { ulid } from 'ulid';
import { parseFuelupsCsv, parseMaintenanceCsv, type ParseResult } from '../lib/csv-parser.js';
import { Failure } from '../lib/failure.js';
import { fillups } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import type { VehicleRef } from '../lib/records/store.js';
import { success } from '../lib/response.js';
import { deleteUnusedUpload, isOwnCsvImportKey } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';
import { requireVehicle } from '../lib/vehicleAccess.js';

export const handler = serve('importData', { importCsv, recalculateMetrics });

let s3Client: S3Client | null = null;
function getS3Client(): S3Client {
  if (!s3Client) s3Client = new S3Client({});
  return s3Client;
}

/** Same limit as uploads (PresignRequest.fileSize), checked again here before reading the file */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

/**
 * Read an uploaded CSV, refusing one over MAX_IMPORT_BYTES before its body is read into memory.
 */
async function downloadCsv(key: string): Promise<string> {
  const bucket = process.env.PHOTOS_BUCKET;
  if (!bucket) throw new Error('Missing environment variable: PHOTOS_BUCKET');
  try {
    const object = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (object.ContentLength === undefined || object.ContentLength > MAX_IMPORT_BYTES) {
      (object.Body as { destroy?: () => void } | undefined)?.destroy?.();
      throw new Failure('VALIDATION_ERROR', 'CSV file exceeds maximum of 10 MB');
    }
    return await object.Body!.transformToString('utf-8');
  } catch (err: unknown) {
    const code = (err as { name?: string }).name;
    if (code === 'NoSuchKey' || code === 'AccessDenied') {
      throw new Failure('NOT_FOUND', 'CSV file not found');
    }
    throw err;
  }
}

/**
 * POST …/import/{type} — import a Fuelly CSV. Every row becomes a new record: there is no
 * duplicate filtering, because several entries a day are allowed.
 */
async function importCsv({ params, body, userId, requestId, log }: ApiRequest<'importCsv'>) {
  const vehicle = await requireVehicle(userId, params.vehicleId, 'import');
  if (params.type !== 'fuelups' && params.type !== 'maintenance') {
    throw new Failure('VALIDATION_ERROR', "Import type must be 'fuelups' or 'maintenance'");
  }

  // Only allow importing a CSV uploaded for this vehicle — presignUrl stores it under the
  // vehicle owner's ID — so one user can't read another user's uploads by passing an arbitrary key.
  if (!isOwnCsvImportKey(body.s3Key, vehicle.ownerUserId, vehicle.vehicleId)) {
    throw new Failure('FORBIDDEN', 'You do not have permission to import this file');
  }

  log.info(`Import ${params.type} requested`);
  const csv = await downloadCsv(body.s3Key);
  const result = params.type === 'fuelups' ? await importFuelups(vehicle, csv) : await importMaintenance(vehicle, csv);

  log.info(`Import ${params.type} complete: ${result.imported} imported, ${result.skipped} skipped`);
  for (const problem of result.errors) log.error(`Import ${params.type}: ${problem}`);
  // The file holds the vehicle's whole history. Kept when something went wrong, to look into it.
  if (result.errors.length === 0) await deleteUnusedUpload(body.s3Key, log);
  return success(result, requestId);
}

/** Fields every imported record gets */
function newRecord(vehicle: VehicleRef) {
  const now = new Date().toISOString();
  return { vehicleId: vehicle.vehicleId, userId: vehicle.ownerUserId, createdAt: now, updatedAt: now };
}

async function importFuelups(vehicle: VehicleRef, csv: string): Promise<ImportResult> {
  const parsed = requireRecords(parseFuelupsCsv(csv));
  return importResult(parsed, await fillups.addMany(vehicle, parsed.records.map((row) => ({
    ...row,
    ...newRecord(vehicle),
    fillupId: ulid(),
    isBusiness: false,
    // Calculated when they're saved
    pricePerGallon: null,
    milesSinceLastFillup: null,
    mpg: null,
    costPerMile: null,
    daysSinceLastFillup: null,
  }))));
}

async function importMaintenance(vehicle: VehicleRef, csv: string): Promise<ImportResult> {
  const parsed = requireRecords(parseMaintenanceCsv(csv));
  return importResult(parsed, await maintenanceRecords.addMany(vehicle, parsed.records.map((row) => ({
    ...row,
    ...newRecord(vehicle),
    recordId: ulid(),
  }))));
}

function requireRecords<T>(parsed: ParseResult<T>): ParseResult<T> {
  if (parsed.records.length === 0) throw new Failure('VALIDATION_ERROR', 'No valid records found in CSV');
  return parsed;
}

const importResult = (parsed: ParseResult<unknown>, { stored, errors }: { stored: number; errors: string[] }): ImportResult => ({
  totalRows: parsed.totalRows,
  imported: stored,
  skipped: parsed.skipped.length,
  duplicates: 0,
  errors,
});

/** POST …/recalculate — recalculate every fill-up's metrics and remove stale copies */
async function recalculateMetrics({ params, userId, requestId, log }: ApiRequest<'recalculateMetrics'>) {
  const vehicle = await requireVehicle(userId, params.vehicleId, 'import');
  const recalculatedCount = await fillups.recalculate(vehicle);
  log.info(`Recalculate complete: ${recalculatedCount} fillups recalculated`);
  return success({ recalculatedCount }, requestId);
}
