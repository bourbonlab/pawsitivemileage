/**
 * Who may do what with a vehicle: the one place that decides it. The owner may do everything.
 * Anyone else needs a share for the email on their profile, and its permission decides:
 *
 * | Permission           | read | edit-records | import | manage |
 * |----------------------|------|--------------|--------|--------|
 * | readonly             | ✅   |              |        |        |
 * | fuel, maintenance    | ✅   | ✅           |        |        |
 * | full                 | ✅   | ✅           | ✅     |        |
 *
 * 'maintenance' is a legacy level that behaves like 'fuel'.
 *
 * Without any access the answer is "Vehicle not found" (404), the same as for a vehicle that
 * doesn't exist. Someone who can see the vehicle but not do this gets a 403.
 */
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { SharePermission, Vehicle } from '@pawsitivemileage/contracts';
import { getDocClient, getTableName } from './dynamo.js';
import { Failure } from './failure.js';
import type { VehicleRef } from './records/store.js';

export type VehicleAction =
  /** See the vehicle, its records, analytics, reminders and exports */
  | 'read'
  /** Add, change and delete fill-ups and maintenance, with their receipts */
  | 'edit-records'
  /** CSV import and recalculation */
  | 'import'
  /** Change the vehicle, its photo and its shares */
  | 'manage';

const SHARES_ALLOWING: Record<VehicleAction, readonly SharePermission[]> = {
  read: ['readonly', 'fuel', 'maintenance', 'full'],
  'edit-records': ['fuel', 'maintenance', 'full'],
  import: ['full'],
  manage: [],
};

/** A vehicle the caller may use. Records and files belong to its owner, whoever adds them. */
export interface VehicleAccess extends VehicleRef {
  vehicle: Vehicle;
}

/** The vehicle, if the caller may do this with it; throws a 404 or 403 Failure otherwise */
export async function requireVehicle(userId: string, vehicleId: string, action: VehicleAction): Promise<VehicleAccess> {
  const own = await loadVehicle(userId, vehicleId);
  if (own) return { vehicleId, ownerUserId: userId, vehicle: own };

  const share = await findShare(userId, vehicleId);
  if (!share) throw new Failure('NOT_FOUND', 'Vehicle not found');
  if (!SHARES_ALLOWING[action].includes(share.permission)) {
    throw new Failure('FORBIDDEN', action === 'manage' ? "Only the vehicle's owner can do this" : 'You do not have permission to perform this action');
  }

  const vehicle = await loadVehicle(share.ownerUserId, vehicleId);
  if (!vehicle) throw new Failure('NOT_FOUND', 'Vehicle not found');
  return { vehicleId, ownerUserId: share.ownerUserId, vehicle };
}

/** The email on a user's profile, lowercase and trimmed, which shares are granted to */
export async function getUserEmail(userId: string): Promise<string | null> {
  const { Item } = await getDocClient().send(new GetCommand({
    TableName: getTableName('USERS_TABLE'),
    Key: { userId },
    ProjectionExpression: 'email',
  }));
  return Item?.email ? (Item.email as string).toLowerCase().trim() : null;
}

async function loadVehicle(ownerUserId: string, vehicleId: string): Promise<Vehicle | undefined> {
  const { Item } = await getDocClient().send(new GetCommand({
    TableName: getTableName('VEHICLES_TABLE'),
    Key: { userId: ownerUserId, vehicleId },
  }));
  return Item as Vehicle | undefined;
}

async function findShare(userId: string, vehicleId: string): Promise<{ ownerUserId: string; permission: SharePermission } | undefined> {
  const email = await getUserEmail(userId);
  if (!email) return undefined;
  const { Items } = await getDocClient().send(new QueryCommand({
    TableName: getTableName('SHARING_TABLE'),
    IndexName: 'GSI1', // GSI1PK = sharedEmail (lowercase), GSI1SK = vehicleId
    KeyConditionExpression: 'GSI1PK = :email AND GSI1SK = :vehicleId',
    ExpressionAttributeValues: { ':email': email, ':vehicleId': vehicleId },
    Limit: 1,
  }));
  return Items?.[0] as { ownerUserId: string; permission: SharePermission } | undefined;
}
