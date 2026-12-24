import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Fillup, MaintenanceRecord } from '@pawsitivemileage/sdk';

vi.mock('@/components/LocationPicker', () => ({ LocationPicker: () => null }));

import { FillupList } from '@/components/FillupList';
import { MaintenanceList } from '@/components/MaintenanceList';

const fillup = { fillupId: 'F1', date: '2026-10-20', currencySpent: 60, gallonsAdded: 12.5, odometerReading: 11657 } as Fillup;
const record = { recordId: 'M1', customTypeName: 'Tires', datePerformed: '2026-10-20', odometerAtService: 11657, cost: 400 } as MaintenanceRecord;

describe.each([
  { kind: 'fillup', id: 'F1', list: (files: string[], onDelete: () => void) => <FillupList fillups={[{ ...fillup, receiptPhotoKeys: files }]} vehicleId="V" onDelete={onDelete} /> },
  { kind: 'maintenance', id: 'M1', list: (files: string[], onDelete: () => void) => <MaintenanceList records={[{ ...record, receiptPhotoKeys: files }]} vehicleId="V" onDelete={onDelete} /> },
])('deleting a $kind record', ({ kind, id, list }) => {
  async function ask(files: string[]) {
    const onDelete = vi.fn();
    render(list(files, onDelete));
    // One button per layout (phone cards and desktop table); CSS hides one of them
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(`Delete ${kind} from`) })[0]);
    expect(onDelete).not.toHaveBeenCalled();
    return { onDelete, dialog: within(screen.getByRole('dialog')) };
  }

  it('deletes only after confirming', async () => {
    const { onDelete, dialog } = await ask([]);
    expect(dialog.queryByText(/deleted too/)).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(id);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the record when cancelled', async () => {
    const { onDelete, dialog } = await ask([]);
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [['a.jpg'], /Its file is deleted too/],
    [['a.jpg', 'b.pdf'], /Its 2 files are deleted too/],
  ])('says that the files go too: %j', async (files, text) => {
    expect((await ask(files)).dialog.getByText(text)).toBeInTheDocument();
  });
});
