import { ulid } from 'ulid';
import { Failure } from '../lib/failure.js';
import { success } from '../lib/response.js';
import { buildS3Key, getPresignedUploadUrl } from '../lib/s3.js';
import { serve, type ApiRequest } from '../lib/serve.js';
import { sanitizeFilename } from '../lib/validation.js';
import { requireVehicle } from '../lib/vehicleAccess.js';

const PRESIGN_EXPIRATION_SECONDS = 900; // 15 minutes

/** What the caller must be allowed to do with the vehicle to upload each type of file */
const REQUIRED_ACCESS = { 'vehicle-photo': 'manage', 'receipt-photo': 'edit-records', 'csv-import': 'import' } as const;

export const handler = serve('presignUrl', { presignUpload });

async function presignUpload({ body, userId, requestId, log }: ApiRequest<'presignUpload'>) {
  const { uploadType, fileSize, vehicleId, filename, contentType } = body;

  // Sanitize filename to prevent path traversal and malformed S3 keys
  const sanitizedFilename = sanitizeFilename(filename);
  if (!sanitizedFilename) {
    throw new Failure('VALIDATION_ERROR', 'filename contains no valid characters');
  }

  const bucket = process.env.PHOTOS_BUCKET;
  if (!bucket) {
    log.error('PHOTOS_BUCKET environment variable not set');
    throw new Failure('INTERNAL_ERROR', 'An internal error occurred');
  }

  // Files are stored under the vehicle owner's ID, so a shared user's uploads stay with the
  // owner's data (and are removed with the owner's account, not the uploader's).
  const { ownerUserId } = await requireVehicle(userId, vehicleId, REQUIRED_ACCESS[uploadType]);

  // {ownerUserId}/{vehicleId}/{type}/{ulid}-{filename} — the ULID keeps same-named uploads
  // from overwriting each other.
  const key = buildS3Key(ownerUserId, vehicleId, uploadType, ulid(), sanitizedFilename);

  log.info(`Generating presigned URL for ${uploadType}`);

  const url = await getPresignedUploadUrl(bucket, key, contentType, fileSize, PRESIGN_EXPIRATION_SECONDS);

  return success({ url, key, expiresIn: PRESIGN_EXPIRATION_SECONDS }, requestId);
}
