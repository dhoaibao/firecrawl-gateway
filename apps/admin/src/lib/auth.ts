import { apiUrl } from "@/lib/api";

export interface AdminIdentity {
  email: string;
}

export type AuthGuardDecision = "loading" | "redirect-login" | "allow";

export function resolveAuthGuard(state: {
  loading: boolean;
  admin: AdminIdentity | null;
}): AuthGuardDecision {
  if (state.loading) return "loading";
  if (!state.admin) return "redirect-login";
  return "allow";
}

export async function fetchCurrentAdmin(
  fetchImpl: typeof fetch = fetch,
): Promise<AdminIdentity | null> {
  try {
    const res = await fetchImpl(apiUrl("/admin/api/auth/me"), { credentials: "include" });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: AdminIdentity };
    return json.data ?? null;
  } catch {
    return null;
  }
}

export async function loginAdmin(
  email: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AdminIdentity> {
  const res = await fetchImpl(apiUrl("/admin/api/auth/login"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    const json = (await res.json().catch(() => ({ error: "Login failed" }))) as {
      error?: string;
    };
    throw new Error(json.error || "Login failed");
  }

  const json = (await res.json()) as { data: AdminIdentity };
  return json.data;
}

export async function logoutAdmin(fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl(apiUrl("/admin/api/auth/logout"), {
    method: "POST",
    credentials: "include",
  });
}
