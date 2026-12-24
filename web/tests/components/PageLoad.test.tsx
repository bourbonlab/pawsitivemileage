import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { loadPage } from '@/lib/lazyPage';
import { router } from '@/router';
import ErrorPage from '@/pages/ErrorPage';

const gone = () => Promise.reject(new TypeError('error loading dynamically imported module'));

describe('loading a page', () => {
  beforeEach(() => sessionStorage.clear());

  it('returns the page without reloading when its code loads', async () => {
    const reload = vi.fn();
    await expect(loadPage(() => Promise.resolve('page'), reload)).resolves.toBe('page');
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once when the code is gone, then reports the error instead of looping', async () => {
    const reload = vi.fn();
    void loadPage(gone, reload);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    await expect(loadPage(gone, reload)).rejects.toThrow('dynamically imported module');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads again for a later release', async () => {
    const reload = vi.fn();
    sessionStorage.setItem('pageReloadedAt', String(Date.now() - 60_000));
    void loadPage(gone, reload);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('shows the error page, not the raw error, for every route', async () => {
    expect(router.routes).toHaveLength(1);
    expect(router.routes[0]).toHaveProperty('errorElement.type', ErrorPage);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => { throw new Error('secret detail'); };
    render(<RouterProvider router={createMemoryRouter([{ errorElement: <ErrorPage />, children: [{ path: '/', element: <Broken /> }] }])} />);
    expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
  });
});
