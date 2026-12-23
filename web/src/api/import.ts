import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import { refreshVehicleRecords } from './refresh';

export function useImportCsv(vehicleId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ type, s3Key }: { type: 'fuelups' | 'maintenance'; s3Key: string }) =>
      api.importCsv({ params: { vehicleId, type }, body: { s3Key } }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}

export function useRecalculateMetrics(vehicleId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.recalculateMetrics({ params: { vehicleId } }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}
