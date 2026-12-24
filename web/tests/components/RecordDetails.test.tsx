import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Fillup } from '@pawsitivemileage/sdk';

vi.mock('@/components/LocationPicker', () => ({ LocationPicker: () => null }));

import { FillupList } from '@/components/FillupList';

const fillup = {
  vehicleId: '01J0000000000000000000000V',
  fillupId: '01J0000000000000000000000F',
  userId: '00000000-0000-0000-0000-000000000000',
  date: '2026-10-20',
  currencySpent: 60,
  gallonsAdded: 12.5,
  odometerReading: 11657,
  isPartialFill: false,
  isBusiness: false,
  pricePerGallon: 4.8,
  milesSinceLastFillup: 300,
  mpg: 24,
  costPerMile: 0.2,
  daysSinceLastFillup: 9,
  stationName: 'Sheetz',
  notes: 'Topped off before the trip',
  receiptPhotoKeys: ['u/v/receipt-photo/pump.jpg', 'u/v/receipt-photo/01JABCDEFGHJKMNPQRSTVWXYZ0-Payment Receipt.pdf'],
  createdAt: '2026-10-20T00:00:00Z',
  updatedAt: '2026-10-20T00:00:00Z',
} as Fillup;

function renderList(readOnly: boolean) {
  return render(
    <FillupList
      fillups={[fillup]}
      vehicleId={fillup.vehicleId}
      onDelete={vi.fn()}
      readOnly={readOnly}
    />,
  );
}

describe('record details', () => {
  it('every fillup has a View button that shows notes, location and figures without editing', async () => {
    renderList(false);
    // One View button per layout (phone cards and desktop table); CSS hides one of them
    await userEvent.click(screen.getAllByRole('button', { name: /View fillup from/ })[0]);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Topped off before the trip')).toBeInTheDocument();
    expect(within(dialog).getByText('Sheetz')).toBeInTheDocument();
    expect(within(dialog).getByText('11,657')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Edit/ })).toBeInTheDocument();
  });

  it('shows photos, and documents as links with their name', async () => {
    renderList(true);
    await userEvent.click(screen.getAllByRole('button', { name: /View fillup from/ })[0]);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('2 files')).toBeInTheDocument();
    expect(dialog.getByRole('img', { name: /pump\.jpg/ })).toHaveAttribute('src', '/photos/u/v/receipt-photo/pump.jpg');
    expect(dialog.getByRole('link', { name: 'Payment Receipt.pdf' })).toHaveAttribute('href', '/photos/u/v/receipt-photo/01JABCDEFGHJKMNPQRSTVWXYZ0-Payment%20Receipt.pdf');
  });

  it('read-only viewers can open details but get no Edit button', async () => {
    renderList(true);
    await userEvent.click(screen.getAllByRole('button', { name: /View fillup from/ })[0]);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Topped off before the trip')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Edit/ })).toBeNull();
  });
});
