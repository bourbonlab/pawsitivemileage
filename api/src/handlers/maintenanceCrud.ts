import { GetCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import type { MaintenanceRecord, MaintenanceSchema, Vehicle } from '@pawsitivemileage/contracts';
import { requireRecordAccess } from '../lib/authSharing.js';
import { ifMatch } from '../lib/concurrency.js';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { InvalidCursorError } from '../lib/pagination.js';
import { fillups } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import { calculateReminder } from '../lib/reminders.js';
import { success } from '../lib/response.js';
import { deleteReceipt, requireOwnReceipt } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('maintenanceCrud', {
  listMaintenance, createMaintenance, updateMaintenance, deleteMaintenance, listReminders, listVehicleSchemas,
});

/** GET …/maintenance — all records in date order (Req 4.9), or a page with limit/cursor (#26) */
async function listMaintenance({ params, query, userId, requestId, log }: ApiRequest<'listMaintenance'>) {
  await requireRecordAccess(userId, params.vehicleId, 'read');
  log.info('Listing maintenance records');
  try {
    const { items, nextCursor } = await maintenanceRecords.page(params.vehicleId, query);
    return success(items, requestId, 200, nextCursor ? { nextCursor } : undefined);
  } catch (err) {
    if (err instanceof InvalidCursorError) throw new Failure('VALIDATION_ERROR', err.message);
    throw err;
  }
}

/**
 * POST …/maintenance — add a record of a schema's type (schemaId) or a custom type
 * (customTypeName). It belongs to the vehicle owner, even when a shared user adds it.
 * Validates: Requirements 4.4, 4.5
 */
async function createMaintenance({ params, body, newId, userId, requestId, log }: ApiRequest<'createMaintenance'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-maintenance');
  requireOwnReceipt(body.receiptPhotoKey, undefined, vehicle);

  const { schemaId, customTypeName, ...fields } = body;
  const schema = schemaId ? await getSchema(schemaId) : undefined;
  if (schema && !schema.isActive) throw new Failure('VALIDATION_ERROR', 'Maintenance schema is inactive');

  const now = new Date().toISOString();
  const record = await maintenanceRecords.add(vehicle, {
    ...fields,
    vehicleId: vehicle.vehicleId,
    recordId: newId,
    userId: vehicle.ownerUserId,
    ...(schema && { schemaId: schema.schemaId, schemaName: schema.name }),
    ...(customTypeName && { customTypeName }),
    createdAt: now,
    updatedAt: now,
  });

  log.info(`Created maintenance record ${newId}`);
  return success(record, requestId, 201);
}

/** PUT …/maintenance/{recordId} — change the given fields; `receiptPhotoKey: null` removes the receipt */
async function updateMaintenance({ event, params, body, userId, requestId, log }: ApiRequest<'updateMaintenance'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-maintenance');

  const { record, previous } = await maintenanceRecords.change(vehicle, params.recordId, {
    expectedUpdatedAt: ifMatch(event),
    async edit(existing): Promise<MaintenanceRecord> {
      requireOwnReceipt(body.receiptPhotoKey, existing.receiptPhotoKey, vehicle);
      const { receiptPhotoKey, schemaId: _schemaId, customTypeName: _customTypeName, ...fields } = body;
      return {
        ...existing,
        ...fields,
        ...(await editedType(body, existing)),
        // null leaves these as they are: a record can't be without them
        datePerformed: body.datePerformed ?? existing.datePerformed,
        odometerAtService: body.odometerAtService ?? existing.odometerAtService,
        cost: body.cost ?? existing.cost,
        receiptPhotoKey: receiptPhotoKey === null ? undefined : receiptPhotoKey ?? existing.receiptPhotoKey,
        updatedAt: new Date().toISOString(),
      };
    },
  });
  // Only once the record no longer refers to it
  if (body.receiptPhotoKey === null && previous.receiptPhotoKey) await deleteReceipt(previous.receiptPhotoKey, log);

  log.info(`Updated maintenance record ${params.recordId}`);
  return success(record, requestId);
}

/**
 * The record's type after an update. schemaId: a string switches to that schema, null makes the
 * record a custom type, absent leaves it unchanged. customTypeName: null removes it. Android sends
 * every field, so a custom-type record arrives with `schemaId: null`, and a schedule one with
 * `customTypeName: null`.
 */
async function editedType(body: ApiRequest<'updateMaintenance'>['body'], existing: MaintenanceRecord) {
  let { schemaId, schemaName } = existing;
  if (body.schemaId) {
    const schema = await getSchema(body.schemaId);
    schemaId = schema.schemaId;
    schemaName = schema.name;
  } else if (body.schemaId === null) {
    schemaId = undefined;
    schemaName = undefined;
  }
  const customTypeName = (body.customTypeName === undefined ? existing.customTypeName : body.customTypeName) || undefined;
  if (!schemaId && !customTypeName) throw new Failure('VALIDATION_ERROR', 'Either schemaId or customTypeName is required');
  return { schemaId, schemaName, customTypeName };
}

/** DELETE …/maintenance/{recordId} */
async function deleteMaintenance({ params, userId, requestId, log }: ApiRequest<'deleteMaintenance'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-maintenance');
  await maintenanceRecords.remove(vehicle, params.recordId);
  log.info(`Deleted maintenance record ${params.recordId}`);
  return success({ deleted: true }, requestId);
}

/**
 * GET …/maintenance/schemas — active maintenance types for the add-maintenance form. Unlike
 * /v1/admin/schemas, this is available to the owner and anyone the vehicle is shared with.
 */
async function listVehicleSchemas({ params, userId, requestId }: ApiRequest<'listVehicleSchemas'>) {
  await requireRecordAccess(userId, params.vehicleId, 'read');
  return success(await fetchActiveSchemas(), requestId);
}

/**
 * GET …/maintenance/reminders — for each active schema, compares the vehicle's most recent record
 * of that type with its current odometer and today's date. A schema with no recorded service on
 * this vehicle gets no reminder: reminders start once the user logs the first one, so someone who
 * doesn't track that service isn't told it's overdue.
 * Supports vehicle-level maintenanceOverrides for custom intervals (Req 4.6, 4.7, 4.8).
 */
async function listReminders({ params, userId, requestId, log }: ApiRequest<'listReminders'>) {
  const { vehicleId, ownerUserId } = await requireRecordAccess(userId, params.vehicleId, 'read');
  const vehicle = await getVehicle(ownerUserId, vehicleId);
  if (!vehicle) throw new Failure('NOT_FOUND', 'Vehicle not found');
  log.info('Calculating reminders');

  const [schemas, records, fillupHistory] = await Promise.all([
    fetchActiveSchemas(), maintenanceRecords.all(vehicleId), fillups.all(vehicleId),
  ]);
  // The latest reading, whether it came from a fill-up or a service
  const currentOdometer = Math.max(fillupHistory.at(-1)?.odometerReading ?? 0, records.at(-1)?.odometerAtService ?? 0);
  const currentDate = new Date().toISOString().split('T')[0];

  const reminders = schemas.flatMap((schema) => {
    const lastRecord = records.filter((r) => r.schemaId === schema.schemaId).at(-1);
    if (!lastRecord) return [];

    // Vehicle overrides take precedence (Req 4.6)
    const overrides = vehicle.maintenanceOverrides?.[schema.schemaId];
    return calculateReminder({
      schemaName: schema.name,
      mileageInterval: overrides?.mileageInterval ?? schema.defaultMileageInterval ?? null,
      timeIntervalDays: overrides?.timeIntervalDays ?? schema.defaultTimeIntervalDays ?? null,
      lastServiceOdometer: lastRecord.odometerAtService,
      lastServiceDate: lastRecord.datePerformed,
      currentOdometer,
      currentDate,
    }) ?? [];
  });

  return success(reminders, requestId);
}


// ─── Helper Functions ────────────────────────────────────────────────────────

/** The full vehicle, for its maintenanceOverrides */
async function getVehicle(userId: string, vehicleId: string): Promise<Vehicle | undefined> {
  const { Item } = await getDocClient().send(new GetCommand({ TableName: getTableName('VEHICLES_TABLE'), Key: { userId, vehicleId } }));
  return Item as Vehicle | undefined;
}

async function getSchema(schemaId: string): Promise<MaintenanceSchema> {
  const { Item } = await getDocClient().send(new GetCommand({ TableName: getTableName('SCHEMAS_TABLE'), Key: { schemaId } }));
  if (!Item) throw new Failure('NOT_FOUND', 'Maintenance schema not found');
  return Item as MaintenanceSchema;
}

async function fetchActiveSchemas(): Promise<MaintenanceSchema[]> {
  const { Items } = await getDocClient().send(new ScanCommand({
    TableName: getTableName('SCHEMAS_TABLE'),
    FilterExpression: 'isActive = :active',
    ExpressionAttributeValues: { ':active': true },
  }));
  return (Items ?? []) as MaintenanceSchema[];
}
