import type { QueryClient } from '@tanstack/react-query';

/**
 * Reload everything calculated from a vehicle's fill-ups and maintenance. A change to one record
 * reaches further than its own list: a fill-up moves the odometer that reminders count from and
 * the metrics of the fill-ups after it, and both kinds feed the analytics.
 */
export function refreshVehicleRecords(qc: QueryClient, vehicleId: string): void {
  for (const key of ['fillups', 'maintenance', 'reminders', 'analytics']) {
    void qc.invalidateQueries({ queryKey: [key, vehicleId] });
  }
}
