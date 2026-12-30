'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { User } from '@supabase/supabase-js';
import type { UserProfile, AppRole } from '@/types/database';
import { readSessionProfile } from '@/lib/auth/session-profile';

export function useUserProfile() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profileRequest = useRef(0);

  const supabase = useMemo(() => createClient(), []);

  const fetchProfile = useCallback(
    async (authUser: User | null) => {
      const requestId = ++profileRequest.current;
      setProfile(null);
      setProfileError(null);
      setLoading(true);
      if (!authUser) {
        setProfile(null);
        setLoading(false);
        return;
      }

      try {
        const data = await readSessionProfile(supabase, authUser.id);
        if (requestId !== profileRequest.current) return;
        if (!data)
          throw new Error('Your account profile is missing. Please contact an administrator.');
        setProfile(data);
      } catch (error) {
        if (requestId === profileRequest.current) {
          setProfile(null);
          setProfileError(
            error instanceof Error ? error.message : 'Unable to load your account profile.'
          );
        }
      } finally {
        if (requestId === profileRequest.current) setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    // Read the local session (no network round-trip) for the first hydration;
    // onAuthStateChange stays the source of truth afterwards.
    const mountRequest = profileRequest.current;
    void supabase.auth
      .getSession()
      .then(({ data }) => {
        if (mountRequest !== profileRequest.current) return;
        const authUser = data?.session?.user ?? null;
        setUser(authUser);
        void fetchProfile(authUser);
      })
      .catch(() => {
        // A failed local session read leaves the profile empty; onAuthStateChange
        // still reports the authoritative session.
        if (mountRequest === profileRequest.current) setLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      const authUser = session?.user ?? null;
      setUser(authUser);
      void fetchProfile(authUser);
    });

    return () => {
      // Invalidate any pending profile/session request so unmounted state is never set.
      profileRequest.current += 1;
      subscription.unsubscribe();
    };
  }, [supabase, fetchProfile]);

  const role: AppRole | null = profile?.role || null;
  const isCandidate = profile?.status === 'active' && role === 'candidate';

  return {
    user,
    profile,
    role,
    status: profile?.status || 'pending',
    loading,
    profileError,
    isCandidate,
    refreshProfile: () => fetchProfile(user),
  };
}
