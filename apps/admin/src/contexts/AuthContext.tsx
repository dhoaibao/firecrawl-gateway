import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from "react";
import { onUnauthorized } from "@/lib/api";
import { fetchCurrentAdmin, loginAdmin, logoutAdmin, type AdminIdentity } from "@/lib/auth";

export type { AdminIdentity };

interface AuthContextType {
  admin: AdminIdentity | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchAdmin = useCallback(async () => {
    try {
      setAdmin(await fetchCurrentAdmin());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAdmin();
  }, [fetchAdmin]);

  // The session ended under a signed-in page: clearing the admin sends RequireAuth to the login.
  useEffect(() => onUnauthorized(() => setAdmin(null)), []);

  const login = useCallback(async (email: string, password: string) => {
    setAdmin(await loginAdmin(email, password));
  }, []);

  const logout = useCallback(async () => {
    await logoutAdmin();
    setAdmin(null);
  }, []);

  return (
    <AuthContext.Provider value={{ admin, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
