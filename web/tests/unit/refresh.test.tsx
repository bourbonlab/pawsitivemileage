import { it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/api/client', () => ({ api: new Proxy({}, { get: () => async () => ({}) }) }));

import { useCreateFillup, useDeleteFillup, useUpdateFillup } from '@/api/fillups';
import { useImportCsv, useRecalculateMetrics } from '@/api/import';
import { useCreateMaintenance, useDeleteMaintenance, useUpdateMaintenance } from '@/api/maintenance';

const VID = '01KHKHBG12P5BK5724XW7X0D30';
type AnyMutation = (vehicleId: string, record: object) => { mutate: (input: never) => void; isSuccess: boolean };
const hooks = {
  useCreateFillup, useUpdateFillup, useDeleteFillup, useCreateMaintenance, useUpdateMaintenance, useDeleteMaintenance, useImportCsv, useRecalculateMetrics,
} as unknown as Record<string, AnyMutation>;

it.each(Object.keys(hooks))('%s reloads everything calculated from the records', async (name) => {
  const qc = new QueryClient();
  const keys = [['fillups', VID], ['maintenance', VID], ['reminders', VID], ['analytics', VID], ['analytics', VID, 'yoy']];
  const other = ['analytics', 'another-vehicle'];
  for (const key of [...keys, other]) qc.setQueryData(key, []);

  const { result } = renderHook(() => hooks[name](VID, {}), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  result.current.mutate({} as never);
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  for (const key of keys) expect(qc.getQueryState(key)?.isInvalidated, key.join('/')).toBe(true);
  expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
});
