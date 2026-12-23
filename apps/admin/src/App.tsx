import { Suspense, useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { resolveAuthGuard } from "@/lib/auth";
import { lazyPage } from "@/lib/lazyPage";
import { ToastProvider } from "@/contexts/ToastContext";
import ErrorBoundary from "@/components/ErrorBoundary";
import Sidebar from "@/components/Sidebar";

const Dashboard = lazyPage(() => import("@/pages/Dashboard"));
const Login = lazyPage(() => import("@/pages/Login"));
const ApiKeys = lazyPage(() => import("@/pages/ApiKeys"));
const Configure = lazyPage(() => import("@/pages/Configure"));
const CloudKeys = lazyPage(() => import("@/pages/CloudKeys"));
const Account = lazyPage(() => import("@/pages/Account"));

const signedInPages = [Dashboard, ApiKeys, CloudKeys, Configure, Account];

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background animate-fade-in">
      <div className="flex flex-col items-center gap-4">
        <div className="size-10 animate-pulse rounded-xl border border-white/[0.08] bg-surface-2">
          <div className="size-full rounded-xl bg-gradient-to-br from-white/[0.06] to-transparent"></div>
        </div>
        <div className="h-2 w-24 animate-pulse rounded-full bg-white/[0.06]"></div>
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const decision = resolveAuthGuard(useAuth());
  if (decision === "loading") return <LoadingScreen />;
  if (decision === "redirect-login") return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function AuthenticatedLayout() {
  const { pathname } = useLocation();

  useEffect(() => {
    // Fetch the other pages now so a sidebar click does not wait on the network. A failure is
    // ignored here: opening the page retries the download.
    for (const page of signedInPages) page.preload().catch(() => {});
  }, []);

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="min-w-0 flex-1 pt-14 lg:ml-60 lg:pt-0">
        {/* Keyed by path: the router navigates in a transition, which would otherwise keep the old
            page and sidebar highlight on screen until an unfetched page arrived. */}
        <Suspense key={pathname} fallback={<LoadingScreen />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <BrowserRouter>
          <a href="#content" className="skip-link">
            Skip to content
          </a>
          <Routes>
            <Route
              path="/login"
              element={
                <Suspense fallback={<LoadingScreen />}>
                  <Login />
                </Suspense>
              }
            />
            <Route
              element={
                <RequireAuth>
                  <AuthenticatedLayout />
                </RequireAuth>
              }
            >
              <Route path="/" element={<Dashboard />} />
              <Route path="/api-keys" element={<ApiKeys />} />
              <Route path="/cloud-keys" element={<CloudKeys />} />
              <Route path="/configure" element={<Configure />} />
              <Route path="/account" element={<Account />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </ErrorBoundary>
  );
}
