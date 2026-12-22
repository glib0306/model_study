import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { Lang, LANGUAGES, MessageKey, translate } from './messages';

export interface Me {
  id: number;
  username: string;
  displayName: string;
  preferredLanguage: Lang;
  mustChangePassword: boolean;
  roles: string[];
}

interface SessionState {
  me: Me | null;
  permissions: Set<string>;
  loading: boolean;
  lang: Lang;
  setLang: (l: Lang) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (perm: string) => boolean;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const Ctx = createContext<SessionState | null>(null);
const LANG_KEY = 'mars.lang';
const isLang = (x: unknown): x is Lang => LANGUAGES.some((l) => l.code === x);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [permissions, setPermissions] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [lang, setLangState] = useState<Lang>('en');

  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>('/auth/me');
      const p = await api<{ permissions: string[] }>('/auth/permissions');
      setMe(m);
      setPermissions(new Set(p.permissions));
      const stored = typeof window !== 'undefined' ? window.localStorage.getItem(LANG_KEY) : null;
      if (!isLang(stored) && isLang(m.preferredLanguage)) setLangState(m.preferredLanguage);
    } catch {
      setMe(null);
      setPermissions(new Set());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const stored = window.localStorage.getItem(LANG_KEY);
    if (isLang(stored)) setLangState(stored);
    refresh();
  }, [refresh]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    window.localStorage.setItem(LANG_KEY, l);
    // Remember the choice on the account too, so it follows the user to other machines.
    if (me) api(`/users/${me.id}`, { method: 'PUT', body: { preferredLanguage: l } }).catch(() => undefined);
  }, [me]);

  const logout = useCallback(async () => {
    try { await api('/auth/logout', { method: 'POST' }); } finally {
      setMe(null);
      setPermissions(new Set());
    }
  }, []);

  const value = useMemo<SessionState>(() => ({
    me, permissions, loading, lang, setLang, refresh, logout,
    can: (perm) => permissions.has(perm),
    t: (key, vars) => translate(lang, key, vars),
  }), [me, permissions, loading, lang, setLang, refresh, logout]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside SessionProvider');
  return v;
}
