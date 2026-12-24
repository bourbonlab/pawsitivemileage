/**
 * The files on a fill-up or maintenance record: receipts, photos and documents.
 *
 * `receiptPhotoKeys` is the list. `receiptPhotoKey` is always its first entry, for clients that
 * handle a single file; records stored by such clients may have only that one.
 */
import { MAX_RECEIPT_FILES } from '@pawsitivemileage/contracts';
import { Failure } from './failure.js';
import type { VehicleRef } from './records/store.js';
import { deleteUnusedUpload, photoKeyFieldError } from './s3.js';

interface Receipts {
  receiptPhotoKey?: string | null;
  receiptPhotoKeys?: string[] | null;
}

type ReceiptChanges = Receipts & { addReceiptPhotoKeys?: string[] | null };

/** The record's files, in order */
export function receiptKeys(record: Receipts): string[] {
  return record.receiptPhotoKeys ?? (record.receiptPhotoKey ? [record.receiptPhotoKey] : []);
}

/**
 * Both receipt fields of a record after a create (`existing` is undefined) or an update. Refuses
 * a key that is neither on the record already nor an upload for this vehicle, so a record can't
 * point at (and later delete) another user's file.
 */
export function receiptsAfter(body: ReceiptChanges, existing: Receipts | undefined, vehicle: VehicleRef) {
  const current = receiptKeys(existing ?? {});
  const list = [...new Set([...requested(body, current), ...(body.addReceiptPhotoKeys ?? [])])];
  for (const key of list) {
    if (current.includes(key)) continue;
    const field = body.receiptPhotoKeys?.includes(key) ? 'receiptPhotoKeys' : body.receiptPhotoKey === key ? 'receiptPhotoKey' : 'addReceiptPhotoKeys';
    const problem = photoKeyFieldError(field, key, undefined, vehicle.ownerUserId, vehicle.vehicleId, 'receipt-photo');
    if (problem) throw new Failure('VALIDATION_ERROR', problem);
  }
  if (list.length > MAX_RECEIPT_FILES) throw new Failure('VALIDATION_ERROR', `A record can have at most ${MAX_RECEIPT_FILES} files`);
  return list.length > 0 ? { receiptPhotoKey: list[0], receiptPhotoKeys: list } : { receiptPhotoKey: undefined, receiptPhotoKeys: undefined };
}

/** The list the body asks for, before additions */
function requested({ receiptPhotoKeys, receiptPhotoKey }: Receipts, current: string[]): string[] {
  if (receiptPhotoKeys !== undefined) return receiptPhotoKeys ?? [];
  // A client that handles one file sees and changes only the first: the others must survive it
  if (receiptPhotoKey === undefined || (receiptPhotoKey !== null && current.includes(receiptPhotoKey))) return current;
  return [...(receiptPhotoKey === null ? [] : [receiptPhotoKey]), ...current.slice(1)];
}

/** Delete the files a change took off a record: all of them when it was deleted (`after` is {}). Call it once that change is saved. */
export async function deleteDroppedReceipts(before: Receipts, after: Receipts, log: Parameters<typeof deleteUnusedUpload>[1]): Promise<void> {
  const kept = receiptKeys(after);
  await Promise.all(receiptKeys(before).filter((key) => !kept.includes(key)).map((key) => deleteUnusedUpload(key, log)));
}
