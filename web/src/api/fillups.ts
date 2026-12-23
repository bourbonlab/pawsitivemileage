import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Fillup, OperationBody } from '@pawsitivemileage/sdk';
import { api } from './client';
import { refreshVehicleRecords } from './refresh';
import { useCreate } from './useCreate';

export function useFillups(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['fillups', vehicleId],
    queryFn: () => api.listFillups({ params: { vehicleId: vehicleId! } }),
    enabled: !!vehicleId,
  });
}

export function useFillup(vehicleId: string | undefined, fillupId: string | undefined) {
  return useQuery({
    queryKey: ['fillups', vehicleId, fillupId],
    queryFn: () => api.getFillup({ params: { vehicleId: vehicleId!, fillupId: fillupId! } }),
    enabled: !!vehicleId && !!fillupId,
  });
}

export function useCreateFillup(vehicleId: string) {
  const qc = useQueryClient();
  return useCreate({
    create: (body: OperationBody<'createFillup'>, idempotencyKey) => api.createFillup({ params: { vehicleId }, body, idempotencyKey }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}

/** Saves changes to `fillup`, unless it was changed elsewhere since it was loaded (409) */
export function useUpdateFillup(vehicleId: string, fillup: Pick<Fillup, 'fillupId' | 'updatedAt'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OperationBody<'updateFillup'>) =>
      api.updateFillup({ params: { vehicleId, fillupId: fillup.fillupId }, body, ifMatch: fillup.updatedAt }),
    // Also after a refusal: the record may be newer than the one shown
    onSettled: () => refreshVehicleRecords(qc, vehicleId),
  });
}

export function useDeleteFillup(vehicleId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fillupId: string) => api.deleteFillup({ params: { vehicleId, fillupId } }),
    onSuccess: () => refreshVehicleRecords(qc, vehicleId),
  });
}
