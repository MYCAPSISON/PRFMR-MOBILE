import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiFetch, clearSession, loadSession, loginWithXhr, setAuthErrorCallback } from "@/lib/api";
import { queryClient } from "@/lib/queryClient";
import { resetRevenueCatForLogout } from "@/lib/revenuecat";

export interface User {
  id: number;
  email: string;
  username: string;
  displayName?: string;
  currentWeight?: number;
  height?: number;
  age?: number;
  gender?: "male" | "female";
  goal?: "fat_loss" | "maintenance" | "weight_gain";
  activityLevel?: string;
  experienceLevel?: string;
  mainSport?: string;
  sport?: string;
  weightClass?: string;
  bodyFatPct?: number;
  fightCampActive?: boolean;
  fightDate?: string;
  targetCalories?: number;
  targetProtein?: number;
  targetCarbs?: number;
  targetFat?: number;
  createdAt?: string;
  isFounding?: boolean;
  is_founding?: boolean;
}

// The server never returns an `onboardingComplete` field on the User object.
// Server-side, onboarding status is inferred the same way: targetCalories
// only gets populated at the very end of POST /user/me/onboard, once macros
// have been calculated, so it doubles as the completion flag. Mirror that
// exact check here instead of a broader client-side guess.
export function isOnboardingComplete(profile: User | null | undefined): boolean {
  if (!profile) return false;
  return profile.targetCalories != null;
}

interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  loginPromptId: number | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, username: string, password: string, inviteCode: string) => Promise<void>;
  logout: () => Promise<void>;
  refetchUser: () => Promise<User | null>;
  markSuccessfulLogin: (profile: User | null) => void;
  consumeLoginPrompt: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loginPromptId, setLoginPromptId] = useState<number | null>(null);

  const fetchUser = useCallback(async () => {
    try {
      const data = await apiFetch<User>("/user/me");
      const profile = { ...data, isFounding: data.isFounding ?? data.is_founding ?? false };
      setUser(profile);
      return profile;
    } catch {
      setUser(null);
      return null;
    }
  }, []);

  const markSuccessfulLogin = useCallback((profile: User | null) => {
    setLoginPromptId(isOnboardingComplete(profile) ? Date.now() : null);
  }, []);

  const consumeLoginPrompt = useCallback(() => setLoginPromptId(null), []);

  // On app start: restore saved cookies from secure storage, then check auth
  useEffect(() => {
    let active = true;

    const restoreSession = async () => {
      try {
        await loadSession();
        await fetchUser();
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, [fetchUser]);

  // Register a 401 callback so apiFetch can clear stale sessions automatically
  useEffect(() => {
    setAuthErrorCallback(() => {
      void resetRevenueCatForLogout();
      clearSession();
      setUser(null);
    });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    // XHR is used here because React Native's Fetch API hides Set-Cookie
    // headers from JavaScript (mimics browser security). XHR exposes them.
    await loginWithXhr(email, password);

    // Always fetch the full profile after login rather than trusting the
    // login response body — it only returns a minimal user object
    // (id, email, username, emailVerified) and is missing onboardingComplete
    // and other profile fields. Using it directly made already-onboarded
    // users get bounced back into the onboarding wizard on every login.
    const profile = await fetchUser();
    markSuccessfulLogin(profile);
  }, [fetchUser, markSuccessfulLogin]);

  const register = useCallback(async (email: string, username: string, password: string, inviteCode: string) => {
    await apiFetch<{ user: User }>("/auth/register", {
      method: "POST",
      // API expects "inviteToken" (§34.4), not "inviteCode"
      body: { email, username, password, inviteToken: inviteCode },
    });
    await fetchUser();
  }, [fetchUser]);

  const logout = useCallback(async () => {
    // Fail closed immediately so the router leaves every protected/paywall
    // route before the RevenueCat and server logout requests can emit an
    // intermediate "not entitled" state for the old account.
    setUser(null);
    setLoginPromptId(null);
    queryClient.clear();
    try {
      await Promise.all([
        resetRevenueCatForLogout(),
        apiFetch("/auth/logout", { method: "POST" }).catch(() => undefined),
      ]);
    } catch {
      // Local logout must still finish when a remote service is unavailable.
    }
    await clearSession();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: !!user,
        loginPromptId,
        login,
        register,
        logout,
        refetchUser: fetchUser,
        markSuccessfulLogin,
        consumeLoginPrompt,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
