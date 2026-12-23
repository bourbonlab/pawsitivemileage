import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { MaintenanceRecord, OperationBody } from '@pawsitivemileage/sdk';
import { api } from './client';
import { refreshVehicleRecords } from './refresh';
import { useCreate } from './useCreate';

export function useMaintenanceRecords(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['maintenance', vehicleId],
    queryFn: () => api.listMaintenance({ params: { vehicleId: vehicleId! } }),
    enabled: !!vehicleId,
  });
}

export function useReminders(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['reminders', vehicleId],
    queryFn: () => api.listReminders({ params: { vehicleId: vehicleId! } }),
    enabled: !!vehicleId,
  });
}

/** Active maintenance types for a vehicle — available to the owner and shared users (not admin-only). */
export function useMaintenanceSchemas(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['maintenanceSchemas', vehicleId],
    queryFn: () => api.listVehicleSchemas({ params: { vehicleId: vehicleId! } }),
    enabled: !!vehicleId,
  });
}

export function useCreateMaintenance(vehicleId: string) {
  const qc = useQueryClient();
  return useCreate({
    create: (body: OperationBody<'createMaintenance'>, idempotencyKey) => api.createMaintenance({ params: { vehicleId }, body, idempotencyKey }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}

/** Saves changes to `record`, unless it was changed elsewhere since it was loaded (409) */
export function useUpdateMaintenance(vehicleId: string, record: Pick<MaintenanceRecord, 'recordId' | 'updatedAt'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OperationBody<'updateMaintenance'>) =>
      api.updateMaintenance({ params: { vehicleId, recordId: record.recordId }, body, ifMatch: record.updatedAt }),
    // Also after a refusal: the record may be newer than the one shown
    onSettled: () => refreshVehicleRecords(qc, vehicleId),
  });
}

export function useDeleteMaintenance(vehicleId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (recordId: string) => api.deleteMaintenance({ params: { vehicleId, recordId } }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}
