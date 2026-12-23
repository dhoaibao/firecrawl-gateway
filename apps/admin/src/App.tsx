import { Suspense, useEffect } from "react";
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  useLocation,
} from "react-router-dom";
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

function RootLayout() {
  return (
    // Inside the route tree: a data router would otherwise catch page errors with its own screen.
    <ErrorBoundary>
      {/* A followed hash adds a history entry the router did not create, and Back onto such an
          entry cannot be blocked, so move focus without navigating. */}
      <a
        href="#content"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      <Outlet />
    </ErrorBoundary>
  );
}

// A data router, because blocking a navigation away from unsaved edits needs one.
const router = createBrowserRouter([
  {
    element: <RootLayout />,
    children: [
      {
        path: "/login",
        element: (
          <Suspense fallback={<LoadingScreen />}>
            <Login />
          </Suspense>
        ),
      },
      {
        element: (
          <RequireAuth>
            <AuthenticatedLayout />
          </RequireAuth>
        ),
        children: [
          { path: "/", element: <Dashboard /> },
          { path: "/api-keys", element: <ApiKeys /> },
          { path: "/cloud-keys", element: <CloudKeys /> },
          { path: "/configure", element: <Configure /> },
          { path: "/account", element: <Account /> },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </ErrorBoundary>
  );
}
