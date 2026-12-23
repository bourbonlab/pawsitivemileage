import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { OperationBody, Vehicle } from '@pawsitivemileage/sdk';
import { api } from './client';
import { useCreate } from './useCreate';

export function useVehicles(filter?: 'active' | 'archived') {
  return useQuery({
    queryKey: ['vehicles', filter],
    queryFn: () => api.listVehicles({ query: filter ? { status: filter } : undefined }),
  });
}

export function useVehicle(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['vehicles', vehicleId],
    queryFn: () => api.getVehicle({ params: { vehicleId: vehicleId! } }),
    enabled: !!vehicleId,
  });
}

export function useCreateVehicle() {
  const qc = useQueryClient();
  return useCreate({
    create: (body: OperationBody<'createVehicle'>, idempotencyKey) => api.createVehicle({ body, idempotencyKey }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['vehicles'] });
    },
  });
}

/** Saves changes to `vehicle`, unless it was changed elsewhere since it was loaded (409) */
export function useUpdateVehicle(vehicle: Pick<Vehicle, 'vehicleId' | 'updatedAt'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OperationBody<'updateVehicle'>) =>
      api.updateVehicle({ params: { vehicleId: vehicle.vehicleId }, body, ifMatch: vehicle.updatedAt }),
    // Also after a refusal: the vehicle may be newer than the one shown
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['vehicles'] });
    },
  });
}

/** Sets one flag whatever else changed, so there's no version check */
export function useArchiveVehicle(vehicleId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (archive: boolean) => api.archiveVehicle({ params: { vehicleId }, body: { isArchived: archive } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['vehicles'] });
    },
  });
}
