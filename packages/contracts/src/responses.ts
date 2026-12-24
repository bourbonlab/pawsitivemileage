/**
 * Computed (non-entity) responses, as the API actually returns them (probed 2026-10-21).
 */
import * as z from 'zod';
import { IsoDate, YearMonth, responseObject } from './common.js';
import { User } from './entities.js';

const Trend = z.enum(['up', 'down', 'flat']);

export const AnalyticsDashboard = responseObject({
  mpgOverTime: z.array(z.object({ date: IsoDate, mpg: z.number() })),
  monthlySpending: z.array(z.object({ month: YearMonth, totalSpent: z.number() })),
  costPerMileTrend: z.array(z.object({ date: IsoDate, costPerMile: z.number() })),
  pricePerGallonTrend: z.array(z.object({ date: IsoDate, pricePerGallon: z.number() })),
  milesPerMonth: z.array(z.object({ month: YearMonth, miles: z.number() })),
  fillupFrequency: z.array(z.object({ month: YearMonth, count: z.number() })),
});
export type AnalyticsDashboard = z.infer<typeof AnalyticsDashboard>;

/** Year-over-year. Note: `year` is a string, and trends are per summary, compared with the previous year. */
export const YearOverYear = responseObject({
  summaries: z.array(responseObject({
    year: z.string().regex(/^\d{4}$/),
    totalSpent: z.number(),
    totalGallons: z.number(),
    averageMpg: z.number().nullable().describe('null when the year has no computable MPG (e.g. a single fill-up)'),
    totalMiles: z.number(),
    maintenanceCost: z.number(),
    trends: z.object({
      totalSpent: Trend,
      totalGallons: Trend,
      averageMpg: Trend,
      totalMiles: Trend,
      maintenanceCost: Trend,
    }),
  })),
});
export type YearOverYear = z.infer<typeof YearOverYear>;

export const SummaryCard = responseObject({
  year: z.number(),
  totalMiles: z.number(),
  totalFuelCost: z.number(),
  averageMpg: z.number().nullable(),
  fillupCount: z.number(),
  totalMaintenanceCost: z.number(),
});
export type SummaryCard = z.infer<typeof SummaryCard>;

/** CSV exports: a presigned download URL (expires after 1 hour) */
export const CsvExport = responseObject({
  downloadUrl: z.url(),
  recordCount: z.number().int(),
});
export type CsvExport = z.infer<typeof CsvExport>;

/** The PDF report at `downloadUrl` (expires after 1 hour), and the figures in it */
export const Report = responseObject({
  vehicle: z.object({ nickname: z.string(), make: z.string(), model: z.string(), year: z.number() }),
  dateRange: z.object({ startDate: z.string().nullable(), endDate: z.string().nullable() }),
  fuelSummary: z.object({
    totalSpent: z.number(),
    totalGallons: z.number(),
    averageMpg: z.number().nullable(),
    totalMiles: z.number(),
    fillupCount: z.number().int(),
  }),
  maintenanceSummary: z.object({ totalCost: z.number(), recordCount: z.number().int() }),
  charts: z.object({
    mpgOverTime: z.array(z.object({ date: z.string(), mpg: z.number() })),
    monthlySpending: z.array(z.object({ month: YearMonth, totalSpent: z.number() })),
  }),
  note: z.string().describe('Informational text'),
  downloadUrl: z.url().describe('The PDF'),
});
export type Report = z.infer<typeof Report>;

export const PresignResult = responseObject({
  url: z.url().describe('PUT the file here with exactly the requested Content-Type and fileSize; S3 rejects anything else (403)'),
  key: z.string().describe('Store this on the record (photoKey / receiptPhotoKeys) or pass it to import'),
  expiresIn: z.number().int().describe('Seconds'),
});
export type PresignResult = z.infer<typeof PresignResult>;

export const ImportResult = responseObject({
  totalRows: z.number().int(),
  imported: z.number().int(),
  skipped: z.number().int(),
  duplicates: z.number().int(),
  errors: z.array(z.string()),
});
export type ImportResult = z.infer<typeof ImportResult>;

export const RecalculateResult = responseObject({ recalculatedCount: z.number().int() });

export const AccountDeleted = responseObject({ message: z.string() });

/** GET /v1/meta: what installed clients need before signing in (#23) */
export const Meta = responseObject({
  apiVersion: z.literal('v1'),
  minimumVersions: z.record(z.string(), z.string()).describe(
    'Lowest supported client version per platform (android, ios, cli). Older clients should require an update.',
  ),
  features: z.record(z.string(), z.boolean()).describe('Feature flags'),
  links: z.object({
    privacyPolicy: z.url(),
    terms: z.url(),
    accountDeletion: z.url().describe('Where a signed-in user can delete their account and data'),
  }),
  serverTime: z.iso.datetime().describe('For detecting clock skew'),
  auth: z.object({
    issuer: z.url().describe('OIDC issuer; tokens are validated against it'),
    domain: z.string().describe('Cognito Hosted UI host: /oauth2/authorize, /oauth2/token, /logout'),
    scopes: z.array(z.string()).describe('Scopes to request'),
    clients: z.record(z.string(), z.object({
      clientId: z.string(),
      redirectUri: z.string(),
      logoutUri: z.string(),
    })).describe('Public PKCE clients per platform (android, cli)'),
  }).optional().describe('Sign-in configuration for native clients: authorization code + PKCE through the Hosted UI'),
});
export type Meta = z.infer<typeof Meta>;

export const AdminStats = responseObject({
  totalUsers: z.number().int(),
  activeUsers: z.number().int().describe('Users with a fill-up in the last 30 days'),
  totalFillups: z.number().int(),
  totalVehicles: z.number().int(),
  usageTrends: z.array(z.object({ month: YearMonth, count: z.number().int() })).describe('Fill-ups per month, last 6 months'),
});
export type AdminStats = z.infer<typeof AdminStats>;

export const AdminUserStats = User.extend({
  vehicleCount: z.number().int(),
  fillupCount: z.number().int(),
  lastActive: z.string().optional().describe('Date of the last fill-up (YYYY-MM-DD), or the profile updatedAt timestamp if none'),
});
export type AdminUserStats = z.infer<typeof AdminUserStats>;
