/** Adding and editing records through the real forms and hooks, down to the request that's sent */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError, type Fillup, type MaintenanceRecord, type Vehicle } from '@pawsitivemileage/sdk';

const V = '01J0000000000000000000000V';
const api = vi.hoisted(() => ({
  createFillup: vi.fn(), updateFillup: vi.fn(), listFillups: vi.fn(), deleteFillup: vi.fn(),
  createMaintenance: vi.fn(), updateMaintenance: vi.fn(), listMaintenance: vi.fn(), listReminders: vi.fn(), listVehicleSchemas: vi.fn(),
  getVehicle: vi.fn(), updateVehicle: vi.fn(), listSharedVehicles: vi.fn(), presignUpload: vi.fn(),
}));
vi.mock('@/api/client', () => ({ api }));
vi.mock('@/components/FillupMap', () => ({ FillupMap: () => null }));
vi.mock('@/components/VehicleDash', () => ({ VehicleDash: () => null }));

import AddFillupPage from '@/pages/AddFillupPage';
import AddMaintenancePage from '@/pages/AddMaintenancePage';
import VehicleDetailPage from '@/pages/VehicleDetailPage';

const stamp = '2026-10-20T00:00:00.000Z';
const fillup = {
  vehicleId: V, fillupId: 'F1', userId: 'U', date: '2026-10-20', currencySpent: 60, gallonsAdded: 12.5, odometerReading: 11657.4,
  isPartialFill: false, isBusiness: true, stationName: 'Sheetz', address: '1 Main St', locationLat: 40, locationLng: -75,
  notes: 'Topped off', receiptPhotoKeys: [`U/${V}/receipt-photo/old.jpg`], createdAt: stamp, updatedAt: stamp,
} as Fillup;
const service = {
  vehicleId: V, recordId: 'M1', userId: 'U', customTypeName: 'Tires', datePerformed: '2026-10-01', odometerAtService: 11000, cost: 400,
  location: 'Old Garage', notes: null, createdAt: stamp, updatedAt: stamp,
} as MaintenanceRecord;
const vehicle = { vehicleId: V, userId: 'U', nickname: 'Rover', make: 'Kia', model: 'Soul', year: 2020, vin: 'VIN1', licensePlate: 'ABC', isArchived: false, createdAt: stamp, updatedAt: stamp } as Vehicle;

function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/vehicles/:vehicleId" element={<VehicleDetailPage />} />
          <Route path="/vehicles/:vehicleId/fillups/new" element={<AddFillupPage />} />
          <Route path="/vehicles/:vehicleId/maintenance/new" element={<AddMaintenancePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const field = (label: string | RegExp) => screen.getByLabelText(label);
const fill = async (label: string | RegExp, text: string) => {
  await userEvent.clear(field(label));
  if (text) await userEvent.type(field(label), text);
};
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
  window.scrollTo = vi.fn();
  api.listFillups.mockResolvedValue([fillup]);
  api.listMaintenance.mockResolvedValue([service]);
  api.listReminders.mockResolvedValue([]);
  api.listVehicleSchemas.mockResolvedValue([]);
  api.listSharedVehicles.mockResolvedValue([]);
  api.getVehicle.mockResolvedValue(vehicle);
});

describe('adding a fill-up', () => {
  const enter = async () => {
    open(`/vehicles/${V}/fillups/new`);
    await fill('Amount Spent ($)', '40');
    await fill('Gallons', '10');
    await fill('Odometer Reading', '12000');
  };

  it('retries an unanswered save with the same key, and a different fill-up with a new one', async () => {
    api.createFillup.mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'));
    await enter();
    await press('Save Fillup');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach the server");
    await press('Save Fillup');
    await waitFor(() => expect(api.createFillup).toHaveBeenCalledTimes(2));
    await screen.findByRole('alert');
    await fill('Gallons', '11');
    await press('Save Fillup');
    await waitFor(() => expect(api.createFillup).toHaveBeenCalledTimes(3));

    const [first, second, third] = api.createFillup.mock.calls.map(([args]) => args);
    expect(first.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,255}$/);
    expect(second).toEqual(first);
    expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(first.body).toMatchObject({ currencySpent: 40, gallonsAdded: 10, odometerReading: 12000, isPartialFill: false, notes: null });
  });

  it('goes back to the vehicle once saved', async () => {
    api.createFillup.mockResolvedValue(fillup);
    await enter();
    await press('Save Fillup');
    expect(await screen.findByRole('heading', { name: 'Rover' })).toBeInTheDocument();
  });

  it('a location found while the user is typing keeps both', async () => {
    let found!: (p: { coords: { latitude: number; longitude: number } }) => void;
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { geolocation: { getCurrentPosition: (ok: typeof found) => { found = ok; } } }));
    api.createFillup.mockResolvedValue(fillup);
    await enter();
    await press('Use My Location');
    await fill('Station Name', 'Shell');
    found({ coords: { latitude: 1, longitude: 2 } });
    await screen.findByText(/1\.00000, 2\.00000/);
    await press('Save Fillup');
    expect(api.createFillup.mock.calls[0][0].body).toMatchObject({ stationName: 'Shell', locationLat: 1, locationLng: 2, address: null });
    vi.unstubAllGlobals();
  });
});

describe('editing a fill-up', () => {
  const edit = async () => {
    open(`/vehicles/${V}?tab=fillups`);
    await userEvent.click((await screen.findAllByRole('button', { name: /Edit fillup/ }))[0]);
  };

  it('sends the version it was loaded with, and null for what was emptied', async () => {
    api.updateFillup.mockResolvedValue(fillup);
    await edit();
    for (const label of ['Notes', 'Station Name', 'Address']) await fill(label, '');
    await press('Remove location');
    await press('Save Changes');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateFillup).toHaveBeenCalledWith({
      params: { vehicleId: V, fillupId: 'F1' },
      ifMatch: stamp,
      body: {
        date: '2026-10-20', currencySpent: 60, gallonsAdded: 12.5, odometerReading: 11657.4, isPartialFill: false, isBusiness: true,
        notes: null, stationName: null, address: null, locationLat: null, locationLng: null, receiptPhotoKeys: [`U/${V}/receipt-photo/old.jpg`],
      },
    });
  });

  it('a refused edit stays open with what was typed and says why', async () => {
    api.updateFillup.mockRejectedValue(new ApiError(400, 'VALIDATION_ERROR', 'Odometer reading must be greater than the previous reading of 11000 (2026-10-01)'));
    await edit();
    await fill('Odometer Reading', '500');
    await press('Save Changes');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('greater than the previous reading of 11000');
    expect(field('Odometer Reading')).toHaveValue(500);
  });

  it('a record changed elsewhere is explained, and the list reloaded', async () => {
    api.updateFillup.mockRejectedValue(new ApiError(409, 'CONFLICT', 'This record was changed after you loaded it; reload it and try again'));
    await edit();
    await press('Save Changes');
    expect(await screen.findByRole('alert')).toHaveTextContent('changed somewhere else');
    await waitFor(() => expect(api.listFillups).toHaveBeenCalledTimes(2));
  });
});

describe('files on a record', () => {
  const file = (name: string, type = 'image/jpeg', size?: number) => {
    const made = new File(['x'], name, { type });
    if (size) Object.defineProperty(made, 'size', { value: size });
    return made;
  };
  const key = (name: string) => `U/${V}/receipt-photo/${name}`;
  const choose = (...files: File[]) => userEvent.upload(field('Upload photos and files'), files);
  /** Uploads wait for `answer[name](ok)` */
  const answer: Record<string, (ok: boolean) => void> = {};

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:local');
    URL.revokeObjectURL = vi.fn();
    api.presignUpload.mockImplementation(async ({ body }) => ({ url: `https://s3.test/${body.filename}`, key: key(body.filename), expiresIn: 300 }));
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise((resolve) => { answer[url.split('/').pop()!] = (ok) => resolve({ ok, status: ok ? 200 : 403 }); })));
    api.updateFillup.mockResolvedValue(fillup);
    return () => vi.unstubAllGlobals();
  });
  const editFillup = async () => {
    open(`/vehicles/${V}?tab=fillups`);
    await userEvent.click((await screen.findAllByRole('button', { name: /Edit fillup/ }))[0]);
  };
  const saved = () => api.updateFillup.mock.calls[0][0].body.receiptPhotoKeys;

  it('several upload at once, and saving waits for all of them', async () => {
    await editFillup();
    await choose(file('a.jpg'), file('b.pdf', 'application/pdf'));
    await waitFor(() => expect(Object.keys(answer)).toEqual(expect.arrayContaining(['a.jpg', 'b.pdf'])));
    answer['b.pdf'](true);
    expect(await screen.findByRole('link', { name: 'b.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    answer['a.jpg'](true);
    await screen.findByRole('link', { name: 'a.jpg' });
    await press('Save Changes');
    await waitFor(() => expect(saved()).toEqual([key('old.jpg'), key('b.pdf'), key('a.jpg')]));
  });

  it('removing one keeps the others', async () => {
    await editFillup();
    await choose(file('a.jpg'));
    await waitFor(() => expect(answer['a.jpg']).toBeDefined());
    answer['a.jpg'](true);
    await screen.findByRole('link', { name: 'a.jpg' });
    await press('Remove old.jpg');
    await press('Save Changes');
    await waitFor(() => expect(saved()).toEqual([key('a.jpg')]));
  });

  it('a failed or oversized file is named and left out, and does not block saving', async () => {
    await editFillup();
    await choose(file('bad.jpg'), file('huge.jpg', 'image/jpeg', 11 * 1024 * 1024));
    await waitFor(() => expect(answer['bad.jpg']).toBeDefined());
    answer['bad.jpg'](false);
    expect(await screen.findByText(/Upload failed: 403/)).toBeInTheDocument();
    expect(screen.getByText(/Larger than 10 MB/)).toBeInTheDocument();
    await press('Save Changes');
    await waitFor(() => expect(saved()).toEqual([key('old.jpg')]));
  });

  it('takes 20 files at most', async () => {
    await editFillup();
    await choose(...Array.from({ length: 21 }, (_, i) => file(`${i}.jpg`)));
    expect(screen.getByRole('alert')).toHaveTextContent('only the first 19');
    expect(screen.queryByRole('button', { name: 'Add photos or files' })).toBeNull();
    await waitFor(() => expect(api.presignUpload).toHaveBeenCalledTimes(19));
  });
});

it('a failed delete is shown', async () => {
  api.deleteFillup.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'Internal server error'));
  open(`/vehicles/${V}?tab=fillups`);
  await userEvent.click((await screen.findAllByRole('button', { name: /Delete fillup/ }))[0]);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
});

describe('maintenance', () => {
  it('editing moves an old record\'s location to the address, where it can be changed', async () => {
    api.updateMaintenance.mockResolvedValue(service);
    open(`/vehicles/${V}?tab=service`);
    await userEvent.click(await screen.findByRole('button', { name: /Edit maintenance/ }));
    expect(field('Address')).toHaveValue('Old Garage');
    await press('Save Changes');
    await waitFor(() => expect(api.updateMaintenance).toHaveBeenCalled());
    expect(api.updateMaintenance.mock.calls[0][0]).toMatchObject({ ifMatch: stamp, body: { address: 'Old Garage', location: null, cost: 400, notes: null } });
  });

  it('adding needs a type before it can be saved', async () => {
    open(`/vehicles/${V}/maintenance/new`);
    await fill('Odometer at Service', '12000');
    await fill('Cost ($)', '0');
    expect(screen.getByRole('button', { name: 'Save Maintenance' })).toBeDisabled();
  });
});

it('editing a vehicle clears an emptied VIN and shows a refusal', async () => {
  api.updateVehicle.mockRejectedValueOnce(new ApiError(400, 'VALIDATION_ERROR', 'make is too long')).mockResolvedValue(vehicle);
  open(`/vehicles/${V}`);
  await userEvent.click(await screen.findByRole('button', { name: 'More actions' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit vehicle' }));
  await fill('VIN', '');
  await press('Save Changes');
  expect(await screen.findByRole('alert')).toHaveTextContent('make is too long');
  await press('Save Changes');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.updateVehicle).toHaveBeenLastCalledWith({
    params: { vehicleId: V }, ifMatch: stamp,
    body: { nickname: 'Rover', make: 'Kia', model: 'Soul', year: 2020, vin: null, licensePlate: 'ABC', photoKey: null },
  });
});
