/** A vehicle's maintenance records */
import type { MaintenanceRecord } from '@pawsitivemileage/contracts';
import { recordStore } from './store.js';

export const maintenanceRecords = recordStore<MaintenanceRecord>({
  table: 'MAINTENANCE_TABLE',
  label: 'Maintenance record',
  sortKeyName: 'serviceDateId',
  id: (r) => r.recordId,
  date: (r) => r.datePerformed,
  indexKeys: (r) => ({ GSI1PK: r.userId, GSI1SK: r.datePerformed }),
});
