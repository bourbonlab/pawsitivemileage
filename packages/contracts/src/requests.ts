/**
 * Request bodies and query strings. The API validates every request with these schemas (api/src/lib/serve.ts).
 *
 * Shared conventions:
 * - Required means present and not null or "".
 * - Optional fields may also be null.
 * - Ranges are inclusive.
 * - Unknown fields are ignored.
 * - Bodies are capped at 64 KB.
 */
import * as z from 'zod';
import { DateInput, Ulid } from './common.js';
import { SharePermission } from './entities.js';

const optional = <T extends z.ZodType>(schema: T) => schema.nullish();
const requiredString = () => z.string().min(1);
const maxLen = (n: number) => z.string().max(n);

/** Vehicle model years: 1900 to two years after the current year */
const ModelYear = z.number().int().min(1900).refine((y) => y <= new Date().getFullYear() + 2, {
  // Computed per validation, not baked into the schema, so openapi.json doesn't go stale each January
  error: () => `year must be at most ${new Date().getFullYear() + 2}`,
});

const Latitude = z.number().min(-90).max(90);
const Longitude = z.number().min(-180).max(180);

/** Must be a key returned by POST /v1/upload/presign for this vehicle (or the record's current key) */
const PhotoKey = z.string().describe('Key returned by POST /v1/upload/presign for this vehicle and type');

/** Files (receipts, photos, documents) one fill-up or maintenance record can have */
export const MAX_RECEIPT_FILES = 20;
const ReceiptKeys = z.array(PhotoKey).max(MAX_RECEIPT_FILES);

const receiptFields = {
  receiptPhotoKeys: optional(ReceiptKeys)
    .describe(`The record's files, in order (at most ${MAX_RECEIPT_FILES}). On an update this replaces the whole list and deletes the files left out; null or [] removes them all.`),
  receiptPhotoKey: optional(PhotoKey)
    .describe('The first file only, for clients that handle one. Ignored when receiptPhotoKeys is given. On an update, a new key replaces the first file and null removes it; other files are kept.'),
};

const receiptUpdateFields = {
  ...receiptFields,
  addReceiptPhotoKeys: optional(ReceiptKeys)
    .describe('Files to add after the ones the record has. Adding a file that is already there does nothing, so this is safe to retry.'),
};

// ── Vehicles ────────────────────────────────────────────────────────────────

const vehicleFields = {
  nickname: z.string(),
  make: maxLen(100),
  model: maxLen(100),
  year: ModelYear,
  trim: optional(maxLen(100)),
  color: optional(maxLen(50)),
  vin: optional(maxLen(17)),
  licensePlate: optional(maxLen(20)),
  tankSize: optional(z.number().min(0.1)),
  fuelType: optional(z.string()),
  photoKey: optional(PhotoKey),
};

export const VehicleCreate = z.object({
  ...vehicleFields,
  nickname: requiredString(),
  make: requiredString().max(100),
  model: requiredString().max(100),
});
export type VehicleCreate = z.infer<typeof VehicleCreate>;

export const VehicleUpdate = z.object({
  nickname: optional(vehicleFields.nickname),
  make: optional(vehicleFields.make),
  model: optional(vehicleFields.model),
  year: optional(vehicleFields.year),
  trim: vehicleFields.trim,
  color: vehicleFields.color,
  vin: vehicleFields.vin,
  licensePlate: vehicleFields.licensePlate,
  tankSize: vehicleFields.tankSize,
  fuelType: vehicleFields.fuelType,
  photoKey: vehicleFields.photoKey,
});
export type VehicleUpdate = z.infer<typeof VehicleUpdate>;

export const VehicleArchive = z.object({ isArchived: z.boolean() });

export const VehicleListQuery = z.object({
  status: z.enum(['active', 'archived', 'all']).optional()
    .describe("Default 'active'. Any value other than 'active' or 'archived' returns all vehicles."),
});

/**
 * Pagination for growing lists (#26). Without `limit` the full list is returned, as before.
 */
export const ListQuery = z.object({
  limit: z.coerce.number<number>().int().min(1).max(500).optional().describe('Page size; omit for the full list'),
  cursor: z.string().min(1).optional().describe('`nextCursor` from the previous page'),
  order: z.enum(['asc', 'desc']).optional().describe("'asc' (default): oldest first; 'desc': newest first"),
});
export type ListQuery = z.infer<typeof ListQuery>;

// ── Fill-ups ────────────────────────────────────────────────────────────────

const fillupOptionalFields = {
  isPartialFill: optional(z.boolean()),
  isBusiness: optional(z.boolean()),
  locationLat: optional(Latitude),
  locationLng: optional(Longitude),
  stationName: optional(maxLen(255)),
  address: optional(maxLen(1000)),
  notes: optional(maxLen(1000)),
};

export const FillupCreate = z.object({
  date: DateInput,
  currencySpent: z.number().min(0.01),
  gallonsAdded: z.number().min(0.01),
  odometerReading: z.number().min(0.01),
  ...fillupOptionalFields,
  ...receiptFields,
});
export type FillupCreate = z.infer<typeof FillupCreate>;

/** Every field is optional. A file taken off the record is deleted. */
export const FillupUpdate = z.object({
  date: optional(DateInput),
  currencySpent: optional(z.number().min(0.01)),
  gallonsAdded: optional(z.number().min(0.01)),
  odometerReading: optional(z.number().min(0.01)),
  ...fillupOptionalFields,
  ...receiptUpdateFields,
});
export type FillupUpdate = z.infer<typeof FillupUpdate>;

// ── Maintenance ─────────────────────────────────────────────────────────────

const maintenanceOptionalFields = {
  location: optional(z.string()),
  locationLat: optional(Latitude),
  locationLng: optional(Longitude),
  stationName: optional(z.string()),
  address: optional(z.string()),
  notes: optional(maxLen(1000)),
};

export const MaintenanceCreate = z.object({
  schemaId: optional(Ulid).describe('A maintenance schema; or give customTypeName'),
  customTypeName: optional(maxLen(255)),
  datePerformed: DateInput,
  odometerAtService: z.number().min(0),
  cost: z.number().min(0),
  ...maintenanceOptionalFields,
  ...receiptFields,
}).refine((b) => !!b.schemaId || !!b.customTypeName, {
  message: 'Either schemaId or customTypeName is required',
  path: ['customTypeName'],
});
export type MaintenanceCreate = z.infer<typeof MaintenanceCreate>;

/**
 * Every field is optional. A file taken off the record is deleted.
 * `schemaId: null` makes the record a custom type, and `customTypeName: null` removes the custom
 * name; the record must keep one of the two (400 otherwise).
 */
export const MaintenanceUpdate = z.object({
  schemaId: optional(Ulid).describe('A maintenance schema; null makes the record a custom type (needs customTypeName)'),
  customTypeName: optional(maxLen(255)).describe('null removes it (needs a schemaId)'),
  datePerformed: optional(DateInput),
  odometerAtService: optional(z.number().min(0)),
  cost: optional(z.number().min(0)),
  ...maintenanceOptionalFields,
  ...receiptUpdateFields,
});
export type MaintenanceUpdate = z.infer<typeof MaintenanceUpdate>;

// ── Sharing, profile, uploads, imports, exports ─────────────────────────────

export const ShareCreate = z.object({
  // Trimmed before the format check, like the handler (which also lowercases it)
  email: z.string().trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'email must be a valid email address'),
  permission: SharePermission,
}).describe('Creates the share, or updates the permission of an existing share for this email (200 vs 201)');
export type ShareCreate = z.infer<typeof ShareCreate>;

export const ProfileUpdate = z.object({
  displayName: z.string().max(255).refine((s) => s.trim() !== '', 'displayName is required and must be a non-empty string'),
});
export type ProfileUpdate = z.infer<typeof ProfileUpdate>;

export const UploadType = z.enum(['vehicle-photo', 'receipt-photo', 'csv-import']);
export const UploadContentType = z.enum([
  'image/jpeg', 'image/png', 'image/webp', 'image/heic',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/csv',
]);

export const PresignRequest = z.object({
  uploadType: UploadType.describe(
    'receipt-photo: owner or fuel/maintenance/full share. vehicle-photo: owner only. csv-import: owner or full share.',
  ),
  vehicleId: Ulid,
  filename: requiredString().describe('Sanitized server-side; the stored key gets a unique prefix'),
  contentType: UploadContentType,
  // Signed into the URL with contentType, so S3 rejects a PUT of any other size or type
  fileSize: z.number().int().positive().max(10 * 1024 * 1024, { error: 'File size exceeds maximum of 10 MB' })
    .describe('Bytes, max 10 MB. The PUT must send exactly this many bytes.'),
});
export type PresignRequest = z.infer<typeof PresignRequest>;

export const ImportRequest = z.object({
  s3Key: requiredString().describe('A csv-import key returned by POST /v1/upload/presign for this vehicle'),
});

export const SummaryCardRequest = z.object({ year: z.number() });

export const DateRange = z.object({
  startDate: optional(DateInput),
  endDate: optional(DateInput),
});

// ── Admin ───────────────────────────────────────────────────────────────────

const PositiveInterval = optional(z.number().positive());

export const AdminSchemaCreate = z.object({
  name: requiredString().max(255),
  description: requiredString().max(1000),
  category: requiredString(),
  defaultMileageInterval: PositiveInterval,
  defaultTimeIntervalDays: PositiveInterval,
});

export const AdminSchemaUpdate = z.object({
  name: optional(maxLen(255)),
  description: optional(maxLen(1000)),
  category: optional(z.string()),
  defaultMileageInterval: PositiveInterval,
  defaultTimeIntervalDays: PositiveInterval,
});

export const AdminSchemaActive = z.object({ isActive: z.boolean() });

export const AdminSetAdmin = z.object({ isAdmin: z.boolean() });
