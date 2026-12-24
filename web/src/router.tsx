import { Suspense } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { ProtectedRoute } from './auth/ProtectedRoute';
import { AdminRoute } from './auth/AdminRoute';
import { Layout } from './components/Layout';
import { lazyPage } from './lib/lazyPage';

// Eager-load the login page (first thing users see)
import LoginPage from './pages/LoginPage';
// ...and the error page, which has to work when nothing else loads
import ErrorPage from './pages/ErrorPage';

// Lazy-load everything else
const GaragePage = lazyPage(() => import('./pages/GaragePage'));
const VehicleDetailPage = lazyPage(() => import('./pages/VehicleDetailPage'));
const AddFillupPage = lazyPage(() => import('./pages/AddFillupPage'));
const AddMaintenancePage = lazyPage(() => import('./pages/AddMaintenancePage'));
const AnalyticsPage = lazyPage(() => import('./pages/AnalyticsPage'));
const ExportPage = lazyPage(() => import('./pages/ExportPage'));
const AccountPage = lazyPage(() => import('./pages/AccountPage'));
const AdminUsersPage = lazyPage(() => import('./pages/AdminUsersPage'));
const AdminSchemasPage = lazyPage(() => import('./pages/AdminSchemasPage'));
const AdminStatsPage = lazyPage(() => import('./pages/AdminStatsPage'));
const PrivacyPolicyPage = lazyPage(() => import('./pages/PrivacyPolicyPage'));
const DeleteAccountInfoPage = lazyPage(() => import('./pages/DeleteAccountInfoPage'));
const TermsOfServicePage = lazyPage(() => import('./pages/TermsOfServicePage'));
const NotFoundPage = lazyPage(() => import('./pages/NotFoundPage'));

function SuspenseLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <Layout>
        <Suspense fallback={<div className="flex items-center justify-center min-h-[50vh] text-muted-foreground">Loading…</div>}>
          {children}
        </Suspense>
      </Layout>
    </ProtectedRoute>
  );
}

function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminRoute>
      <Layout>
        <Suspense fallback={<div className="flex items-center justify-center min-h-[50vh] text-muted-foreground">Loading…</div>}>
          {children}
        </Suspense>
      </Layout>
    </AdminRoute>
  );
}

const routes: RouteObject[] = [
  {
    path: '/',
    element: <Navigate to="/garage" replace />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/callback',
    element: <Navigate to="/garage" replace />,
  },
  {
    // Public: Google Play's account-deletion URL (no sign-in needed)
    path: '/delete-account',
    element: (
      <Suspense fallback={null}>
        <DeleteAccountInfoPage />
      </Suspense>
    ),
  },
  {
    path: '/privacy',
    element: (
      <Suspense fallback={null}>
        <PrivacyPolicyPage />
      </Suspense>
    ),
  },
  {
    path: '/terms',
    element: (
      <Suspense fallback={null}>
        <TermsOfServicePage />
      </Suspense>
    ),
  },
  {
    path: '/garage',
    element: <SuspenseLayout><GaragePage /></SuspenseLayout>,
  },
  {
    path: '/vehicles/:vehicleId',
    element: <SuspenseLayout><VehicleDetailPage /></SuspenseLayout>,
  },
  {
    path: '/vehicles/:vehicleId/fillups/new',
    element: <SuspenseLayout><AddFillupPage /></SuspenseLayout>,
  },
  {
    path: '/vehicles/:vehicleId/maintenance/new',
    element: <SuspenseLayout><AddMaintenancePage /></SuspenseLayout>,
  },
  {
    path: '/vehicles/:vehicleId/analytics',
    element: <SuspenseLayout><AnalyticsPage /></SuspenseLayout>,
  },
  {
    path: '/vehicles/:vehicleId/export',
    element: <SuspenseLayout><ExportPage /></SuspenseLayout>,
  },
  {
    path: '/admin/users',
    element: <AdminLayout><AdminUsersPage /></AdminLayout>,
  },
  {
    path: '/admin/schemas',
    element: <AdminLayout><AdminSchemasPage /></AdminLayout>,
  },
  {
    path: '/admin/stats',
    element: <AdminLayout><AdminStatsPage /></AdminLayout>,
  },
  {
    path: '/account',
    element: <SuspenseLayout><AccountPage /></SuspenseLayout>,
  },
  {
    path: '*',
    element: (
      <Suspense fallback={null}>
        <NotFoundPage />
      </Suspense>
    ),
  },
];

export const router = createBrowserRouter([{ errorElement: <ErrorPage />, children: routes }]);
