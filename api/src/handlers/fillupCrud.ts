import type { Fillup } from '@pawsitivemileage/contracts';
import { requireRecordAccess } from '../lib/authSharing.js';
import { ifMatch } from '../lib/concurrency.js';
import { Failure } from '../lib/failure.js';
import { InvalidCursorError } from '../lib/pagination.js';
import { fillups } from '../lib/records/fillups.js';
import { success } from '../lib/response.js';
import { deleteReceipt, requireOwnReceipt } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('fillupCrud', {
  listFillups, getFillup, createFillup, updateFillup, deleteFillup,
});

/** GET …/fillups — all fill-ups in date order, or a page with limit/cursor (#26) */
async function listFillups({ params, query, userId, requestId, log }: ApiRequest<'listFillups'>) {
  await requireRecordAccess(userId, params.vehicleId, 'read');
  log.info('Listing fillups');
  try {
    const { items, nextCursor } = await fillups.page(params.vehicleId, query);
    return success(items, requestId, 200, nextCursor ? { nextCursor } : undefined);
  } catch (err) {
    if (err instanceof InvalidCursorError) throw new Failure('VALIDATION_ERROR', err.message);
    throw err;
  }
}

/** GET …/fillups/{fillupId} */
async function getFillup({ params, userId, requestId, log }: ApiRequest<'getFillup'>) {
  await requireRecordAccess(userId, params.vehicleId, 'read');
  log.info(`Getting fillup ${params.fillupId}`);
  return success(await fillups.find(params.vehicleId, params.fillupId), requestId);
}

/**
 * POST …/fillups — add a fill-up at its place in the history. It belongs to the vehicle owner,
 * even when a shared user adds it.
 */
async function createFillup({ params, body, newId, userId, requestId, log }: ApiRequest<'createFillup'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-fuel');
  requireOwnReceipt(body.receiptPhotoKey, undefined, vehicle);

  const now = new Date().toISOString();
  const fillup = await fillups.add(vehicle, {
    ...body,
    vehicleId: vehicle.vehicleId,
    fillupId: newId,
    userId: vehicle.ownerUserId,
    isPartialFill: body.isPartialFill ?? false,
    isBusiness: body.isBusiness ?? false,
    // Calculated when it's saved
    pricePerGallon: null,
    milesSinceLastFillup: null,
    mpg: null,
    costPerMile: null,
    daysSinceLastFillup: null,
    createdAt: now,
    updatedAt: now,
  });

  log.info(`Created fillup ${newId}`);
  return success(fillup, requestId, 201);
}

/** PUT …/fillups/{fillupId} — change the given fields; `receiptPhotoKey: null` removes the receipt */
async function updateFillup({ event, params, body, userId, requestId, log }: ApiRequest<'updateFillup'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-fuel');

  const { record, previous } = await fillups.change(vehicle, params.fillupId, {
    expectedUpdatedAt: ifMatch(event),
    edit(existing): Fillup {
      requireOwnReceipt(body.receiptPhotoKey, existing.receiptPhotoKey, vehicle);
      const { receiptPhotoKey, ...fields } = body;
      return {
        ...existing,
        ...fields,
        // null leaves these as they are: a fill-up can't be without them
        date: body.date ?? existing.date,
        currencySpent: body.currencySpent ?? existing.currencySpent,
        gallonsAdded: body.gallonsAdded ?? existing.gallonsAdded,
        odometerReading: body.odometerReading ?? existing.odometerReading,
        isPartialFill: body.isPartialFill ?? existing.isPartialFill,
        isBusiness: body.isBusiness ?? existing.isBusiness ?? false,
        receiptPhotoKey: receiptPhotoKey === null ? undefined : receiptPhotoKey ?? existing.receiptPhotoKey,
        updatedAt: new Date().toISOString(),
      };
    },
  });
  // Only once the record no longer refers to it
  if (body.receiptPhotoKey === null && previous.receiptPhotoKey) await deleteReceipt(previous.receiptPhotoKey, log);

  log.info(`Updated fillup ${params.fillupId}`);
  return success(record, requestId);
}

/** DELETE …/fillups/{fillupId} */
async function deleteFillup({ params, userId, requestId, log }: ApiRequest<'deleteFillup'>) {
  const vehicle = await requireRecordAccess(userId, params.vehicleId, 'write-fuel');
  await fillups.remove(vehicle, params.fillupId);
  log.info(`Deleted fillup ${params.fillupId}`);
  return success({ deleted: true }, requestId);
}
