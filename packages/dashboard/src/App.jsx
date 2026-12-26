import React, { useState, useEffect, useCallback, lazy, Suspense, useRef, useMemo } from 'react';
import {
  Terminal, Wifi, WifiOff, LogOut, Layers, Code2, Loader2, Sun, Moon, Contrast,
  Leaf, Snowflake, Ghost, Coffee, Landmark, Flower2, SunDim, Github, Check, Search,
  Shield, Sparkles, CheckCircle, Lock, Users
} from 'lucide-react';
import AuthScreen from './components/auth/AuthScreen.jsx';
import StatusBar from './components/shared/StatusBar.jsx';
import CoreConsole from './components/core/CoreConsole.jsx';
import ErrorBoundary from './components/shared/ErrorBoundary.jsx';
import PairingCodeModal from './components/shared/PairingCodeModal.jsx';
import KeyboardShortcuts from './components/shared/KeyboardShortcuts.jsx';
import NotificationToast, { pushToast } from './components/shared/NotificationToast.jsx';

// Lazy-load routes and heavy components not needed on first paint
const ConnectPage = lazy(() => import('./components/connect/ConnectPage.jsx'));
const LandingPage = lazy(() => import('./components/landing/LandingPage.jsx'));
const DocsPage = lazy(() => import('./components/docs/DocsPage.jsx'));
const ProfilePage = lazy(() => import('./components/profile/ProfilePage.jsx'));
const AdminPage = lazy(() => import('./components/admin/AdminPage.jsx'));
const DashboardChatPage = lazy(() => import('./pages/DashboardChatPage.jsx'));
const DashboardBuildPage = lazy(() => import('./pages/DashboardBuildPage.jsx'));
const DashboardProPage = lazy(() => import('./pages/DashboardProPage.jsx'));
const CommandPalette = lazy(() => import('./components/shared/CommandPalette.jsx'));
const FolderPicker = lazy(() => import('./components/shared/FolderPicker.jsx'));
const SetupWizard = lazy(() => import('./components/shared/SetupWizard.jsx'));
const OnboardingChecklist = lazy(() => import('./components/shared/OnboardingChecklist.jsx'));
const TerminalPage = lazy(() => import('./components/terminal/TerminalPage.jsx'));
import { supabase, isSupabaseConfigured } from './lib/supabase.js';
import {
  checkDaemonHealth, subscribeToDaemon, sendAgentPrompt, subscribeDaemonMessages,
  getFileTree, readFile, writeFile, getGitStatus, getGitDiff,
  gitStage, gitCommit, gitPush, checkSystemCLIs, hasReadyAgent,
  listTerminals, killTerminalById, getOrderDetail,
  submitOrderInput, getDevServerUrl, setDaemonToken,
  setDaemonUrl, bundledDashboard, docsSite,
} from './lib/daemon.js';
import { cn } from './lib/cn';
import { flattenFilePaths } from './lib/tree';

const MODE_KEY  = 'soupz_ide_mode';
const THEME_KEY = 'soupz_theme';
const PROFILE_KEY = 'soupz_profile';
const SYNCED_PROFILE_SETTING_KEYS = [
  MODE_KEY,
  THEME_KEY,
  'soupz_agent',
  'soupz_build_mode',
  'soupz_builder_mode',
  'soupz_enabled_agents',
  'soupz_agent_config',
];

function readSyncedSettingsSnapshot() {
  if (typeof window === 'undefined') return {};
  const snapshot = {};
  for (const key of SYNCED_PROFILE_SETTING_KEYS) {
    const value = localStorage.getItem(key);
    if (value != null) snapshot[key] = value;
  }
  return snapshot;
}

function readProfileMetricsSnapshot() {
  if (typeof window === 'undefined') {
    return { messageCount: 0, agentCount: 0, streak: 0, xp: 0, level: 1 };
  }

  let messageCount = 0;
  let agentCount = 0;
  let streak = 0;

  try {
    const history = JSON.parse(localStorage.getItem('soupz_chat_history') || '[]');
    if (Array.isArray(history)) {
      messageCount = history.filter((item) => item?.role === 'user').length;
    }
  } catch {}

  try {
    const usage = JSON.parse(localStorage.getItem('soupz_agent_usage') || '{}');
    if (usage && typeof usage === 'object') {
      agentCount = Object.keys(usage).length;
    }
  } catch {}

  try {
    const streakState = JSON.parse(localStorage.getItem('soupz_streak') || '{}');
    streak = Number(streakState?.count || 0);
  } catch {}

  const achievementCount = [
    messageCount >= 1,
    messageCount >= 10,
    messageCount >= 50,
    messageCount >= 100,
    agentCount >= 3,
    streak >= 3,
    streak >= 7,
  ].filter(Boolean).length;

  const xp = (messageCount * 10) + (streak * 50) + (achievementCount * 100);
  const level = Math.max(1, Math.floor(xp / 500) + 1);

  return { messageCount, agentCount, streak, xp, level };
}

function readPreferredDisplayName(user) {
  if (typeof window === 'undefined') return user?.email?.split('@')[0] || null;
  try {
    const profile = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') || {};
    const fromProfile = String(profile?.displayName || '').trim();
    if (fromProfile) return fromProfile;
  } catch {}
  return user?.user_metadata?.user_name || user?.user_metadata?.preferred_username || user?.email?.split('@')[0] || null;
}

function applySyncedSettingsSnapshot(snapshot, { setMode, setTheme } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return;

  for (const key of SYNCED_PROFILE_SETTING_KEYS) {
    if (typeof snapshot[key] === 'string') {
      localStorage.setItem(key, snapshot[key]);
    }
  }

  if (typeof snapshot[MODE_KEY] === 'string') {
    setMode?.(snapshot[MODE_KEY]);
  }
  if (typeof snapshot[THEME_KEY] === 'string') {
    const normalized = applyTheme(snapshot[THEME_KEY]);
    localStorage.setItem(THEME_KEY, normalized);
    setTheme?.(normalized);
  }
  if (typeof snapshot.soupz_agent === 'string') {
    window.dispatchEvent(new StorageEvent('storage', { key: 'soupz_agent', newValue: snapshot.soupz_agent }));
  }
}

const THEME_ALIASES = {
  tokyo: 'tokyo-night',
  github: 'github-dark',
};

const SETUP_COMPLETION_KEY = 'soupz_setup_completed_v1';

function readSetupCompletion() {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(localStorage.getItem(SETUP_COMPLETION_KEY) || '{}') || {}; }
  catch { return {}; }
}

function writeSetupCompletion(map) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SETUP_COMPLETION_KEY, JSON.stringify(map));
}

const THEMES = [
  { id: 'dark',         label: 'Soupz Dark',   icon: Moon },
  { id: 'dim',          label: 'Dim',          icon: Contrast },
  { id: 'midnight',     label: 'Midnight',     icon: Ghost },
  { id: 'tokyo-night',  label: 'Tokyo Night',  icon: SunDim },
  { id: 'dracula',      label: 'Dracula',      icon: Ghost },
  { id: 'rose-pine',    label: 'Rose Pine',    icon: Flower2 },
  { id: 'catppuccin',   label: 'Catppuccin',   icon: Coffee },
  { id: 'nord',         label: 'Nord',         icon: Snowflake },
  { id: 'monokai',      label: 'Monokai',      icon: Leaf },
  { id: 'solarized',    label: 'Solarized',    icon: Landmark },
  { id: 'github-dark',  label: 'GitHub Dark',  icon: Github },
  { id: 'light',        label: 'Soupz Light',  icon: Sun },
];

function normalizeTheme(theme) {
  return THEME_ALIASES[theme] || theme;
}

function applyTheme(theme) {
  const normalized = normalizeTheme(theme || 'dark');
  document.documentElement.setAttribute('data-theme', normalized);
  return normalized;
}

function normalizeChangedPath(path = '') {
  const raw = String(path || '').trim();
  if (!raw) return '';
  if (raw.includes('->')) {
    const parts = raw.split('->');
    return parts[parts.length - 1].trim();
  }
  return raw;
}

function toPorcelainLine(statusCode, filePath) {
  const normalizedPath = normalizeChangedPath(filePath);
  if (!normalizedPath) return null;
  const code = String(statusCode || 'M').trim().toUpperCase();
  if (code === '??') return `?? ${normalizedPath}`;
  const one = code[0] || 'M';
  return `${one}  ${normalizedPath}`;
}

function normalizeChangedEntries(input) {
  const list = Array.isArray(input) ? input : [];
  const priority = { U: 4, '?': 4, A: 3, D: 3, M: 2, R: 2, C: 2 };
  const map = new Map();

  list.forEach((entry) => {
    if (entry == null) return;

    let status = 'M';
    let filePath = '';

    if (typeof entry === 'string') {
      const raw = entry.trimEnd();
      if (!raw) return;
      const candidateStatus = raw.slice(0, 2).trim();
      const candidatePath = raw.length >= 4 ? raw.slice(3).trim() : '';
      if (candidatePath) {
        status = candidateStatus || 'M';
        filePath = candidatePath;
      } else {
        filePath = raw.trim();
      }
    } else if (typeof entry === 'object') {
      status = (entry.type || entry.status || 'M').toString();
      filePath = (entry.path || '').toString();
    }

    const normalizedPath = normalizeChangedPath(filePath);
    if (!normalizedPath) return;

    const normalizedStatus = status === '??' ? '??' : (String(status).trim().charAt(0).toUpperCase() || 'M');
    const statusKey = normalizedStatus === '??' ? '?' : normalizedStatus;
    const nextScore = priority[statusKey] || 1;
    const previous = map.get(normalizedPath);
    const previousScore = previous ? (priority[previous.statusKey] || 1) : 0;

    if (!previous || nextScore >= previousScore) {
      map.set(normalizedPath, { statusCode: normalizedStatus, statusKey });
    }
  });

  return Array.from(map.entries())
    .map(([path, meta]) => toPorcelainLine(meta.statusCode, path))
    .filter(Boolean);
}

const initialRouteState = () => ({
  path: typeof window !== 'undefined' ? window.location.pathname : '/',
  search: typeof window !== 'undefined' ? window.location.search : '',
});

export default function App() {
  const [route, setRoute] = useState(initialRouteState);
  const { search } = route;
  const path = bundledDashboard && route.path === '/' ? '/dashboard' : route.path;
  const pairingPage = path === '/code' || path === '/connect';

  const navigate = useCallback((to, replace = false) => {
    if (replace) window.history.replaceState({}, '', to);
    else window.history.pushState({}, '', to);
    setRoute({ path: window.location.pathname, search: window.location.search });
  }, []);

  const getParam = useCallback((key) => {
    return new URLSearchParams(search).get(key);
  }, [search]);

  useEffect(() => {
    function onPop() {
      setRoute({ path: window.location.pathname, search: window.location.search });
    }
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Bootstrap daemon connection from URL query params.
  // This enables one-click links from dev-web stack and phone pairing handoff.
  useEffect(() => {
    if (bundledDashboard || docsSite || path === '/terminal') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const remote = params.get('remote');
      const token = params.get('token');

      if (remote) {
        setDaemonUrl(remote);
        try { sessionStorage.setItem('soupz_auto_remote_hint', '1'); } catch {}
      }
      if (token) setDaemonToken(token);

      if (remote || token) {
        params.delete('remote');
        params.delete('token');
        const next = params.toString();
        const cleaned = `${window.location.pathname}${next ? `?${next}` : ''}${window.location.hash || ''}`;
        window.history.replaceState({}, '', cleaned);
      }
    } catch {
      // Ignore malformed URLs.
    }
  }, []);

  const [user, setUser]           = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [mode, setMode]           = useState(() => localStorage.getItem(MODE_KEY) || 'simple');
  const [theme, setTheme]         = useState(() => {
    const saved = localStorage.getItem(THEME_KEY) || 'dark';
    const normalized = applyTheme(saved);
    if (normalized !== saved) localStorage.setItem(THEME_KEY, normalized);
    return normalized;
  });
  const [workspaceOnline, setWorkspaceOnline] = useState(false);
  const [needsPairing, setNeedsPairing] = useState(null);
  const [workspaceMachine, setWorkspaceMachine] = useState(null);
  const [activeFleet, setActiveFleet] = useState([]); // Track background workers
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeDaemonMessages((msg) => {
      if (msg?.type === 'fleet_update') {
        setActiveFleet(Array.isArray(msg.active) ? msg.active : []);
      }
    });

    const onOrderUpdate = (event) => {
      const detail = event?.detail;
      if (!detail?.status || !detail?.id) return;
      if (detail.status === 'completed') {
        pushToast({
          type: 'success',
          title: 'Order completed',
          message: `Run ${detail.id.slice(0, 8)} finished successfully.`,
        });
      } else if (detail.status === 'failed') {
        pushToast({
          type: 'error',
          title: 'Order failed',
          message: detail.error || `Run ${detail.id.slice(0, 8)} failed.`,
        });
      }
    };

    window.addEventListener('soupz_order_update', onOrderUpdate);
    return () => {
      unsubscribe?.();
      window.removeEventListener('soupz_order_update', onOrderUpdate);
    };
  }, []);
  const [themeOpen, setThemeOpen] = useState(false);

  // File/git state for ProMode
  const [fileTree, setFileTree]   = useState(null);
  const [changedFiles, setChangedFiles] = useState([]);
  // Editor state lifted from ProMode for StatusBar
  const [editorState, setEditorState] = useState(null);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [pairingModalOpen, setPairingModalOpen] = useState(false);
  const [workspaceRoot, setWorkspaceRoot] = useState(null);
  const storedWorkspaceRoot = typeof window !== 'undefined' ? (localStorage.getItem('soupz_workspace_root') || '') : '';
  const activeWorkspaceRoot = workspaceRoot || (bundledDashboard ? '' : storedWorkspaceRoot);
  const setupSignature = useMemo(() => {
    if (typeof window === 'undefined') return 'local::global';
    const host = localStorage.getItem('soupz_hostname') || 'local';
    return `${host}::${activeWorkspaceRoot || 'global'}`;
  }, [activeWorkspaceRoot, workspaceMachine]);
  const previousOnlineRef = useRef(null);
  const settingsSyncRef = useRef({ hydratedUserId: null, lastSerialized: '' });

  useEffect(() => {
    const previous = previousOnlineRef.current;
    if (previous === null) {
      previousOnlineRef.current = workspaceOnline;
      return;
    }
    if (previous !== workspaceOnline) {
      if (workspaceOnline) {
        pushToast({
          type: 'success',
          title: 'Daemon connected',
          message: workspaceMachine ? `Connected to ${workspaceMachine}.` : 'Connected to local daemon.',
        });
      } else {
        pushToast({
          type: 'warning',
          title: 'Daemon disconnected',
          message: 'Trying to reconnect. Run npx soupz-cli if the daemon is down.',
        });
      }
      previousOnlineRef.current = workspaceOnline;
    }
  }, [workspaceOnline, workspaceMachine]);

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const flattenedFilePaths = useMemo(() => flattenFilePaths(fileTree || []), [fileTree]);

  const [devServerUrl, setDevServerUrl] = useState(null);
  useEffect(() => {
    let ignore = false;
    let timer = null;
    async function poll() {
      if (!workspaceOnline) {
        setDevServerUrl(null);
        return;
      }
      try {
        const result = await getDevServerUrl();
        if (!ignore) setDevServerUrl(result?.url || null);
      } catch {
        if (!ignore) setDevServerUrl(null);
      }
      timer = setTimeout(poll, 15000);
    }
    poll();
    return () => {
      ignore = true;
      if (timer) clearTimeout(timer);
    };
  }, [workspaceOnline]);

  // Auto-check setup on mount/login
  useEffect(() => {
    if (!user || !workspaceOnline) return;
    const completionMap = readSetupCompletion();
    const entry = completionMap[setupSignature];
    const sessionKey = `soupz_setup_dismissed::${setupSignature}`;
    if (entry?.completedAt) {
      setSetupOpen(false);
      return;
    }
    if (typeof window !== 'undefined' && sessionStorage.getItem(sessionKey) === '1') {
      return;
    }
    checkSystemCLIs().then(clis => {
      if (!Array.isArray(clis) || clis.length === 0) return;
      if (!hasReadyAgent(clis)) {
        setSetupOpen(true);
      } else {
        completionMap[setupSignature] = {
          completedAt: Date.now(),
          versions: clis.reduce((acc, cli) => {
            acc[cli.name] = cli.version || null;
            return acc;
          }, {}),
        };
        writeSetupCompletion(completionMap);
        setSetupOpen(false);
      }
    }).catch(() => {});
  }, [user, workspaceOnline, setupSignature]);

  const handleSetupClose = useCallback((detail = {}) => {
    const sessionKey = `soupz_setup_dismissed::${setupSignature}`;
    if (detail.completed && Array.isArray(detail.clis)) {
      const map = readSetupCompletion();
      map[setupSignature] = {
        completedAt: Date.now(),
        versions: detail.clis.reduce((acc, cli) => {
          acc[cli.name] = cli.version || null;
          return acc;
        }, {}),
      };
      writeSetupCompletion(map);
    } else if (typeof window !== 'undefined') {
      sessionStorage.setItem(sessionKey, '1');
    }
    setSetupOpen(false);
  }, [setupSignature]);

  useEffect(() => {
    function handleKey(e) {
      const key = String(e.key || '').toLowerCase();

      // Browser-safe mode switching: Alt+1/2/3.
      // Cross-platform fallback: Cmd/Ctrl+Shift+1/2/3 (avoids browser tab switch conflicts).
      const toSimple =
        (e.altKey && !e.metaKey && !e.ctrlKey && key === '1')
        || ((e.metaKey || e.ctrlKey) && e.shiftKey && key === '1');
      if (toSimple) { e.preventDefault(); setMode('simple'); return; }

      const toPro =
        (e.altKey && !e.metaKey && !e.ctrlKey && key === '2')
        || ((e.metaKey || e.ctrlKey) && e.shiftKey && key === '2');
      if (toPro) { e.preventDefault(); setMode('pro'); return; }

      const toBuilder =
        (e.altKey && !e.metaKey && !e.ctrlKey && key === '3')
        || ((e.metaKey || e.ctrlKey) && e.shiftKey && key === '3');
      if (toBuilder) { e.preventDefault(); setMode('builder'); return; }

      // Cmd+Shift+P: Command Palette
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'p') { e.preventDefault(); setCmdPaletteOpen(v => !v); }
      // Cmd+Shift+K and Cmd+/: Keyboard shortcuts overlay
      if ((e.metaKey || e.ctrlKey) && ((e.shiftKey && key === 'k') || key === '/')) {
        e.preventDefault();
        setShortcutsOpen(v => !v);
        return;
      }
      // Cmd+K: also opens palette (common shortcut)
      if ((e.metaKey || e.ctrlKey) && key === 'k' && !e.shiftKey) { e.preventDefault(); setCmdPaletteOpen(v => !v); return; }
      // Cmd+O: Open folder on connected machine
      if ((e.metaKey || e.ctrlKey) && key === 'o' && !e.shiftKey) { e.preventDefault(); setFolderPickerOpen(v => !v); }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  async function handleOpenFolder(folderPath) {
    setWorkspaceRoot(folderPath);
    if (!bundledDashboard) localStorage.setItem('soupz_workspace_root', folderPath);
    try {
      const treeData = await getFileTree(folderPath);
      if (treeData?.tree) {
        const children = Array.isArray(treeData.tree) ? treeData.tree : (treeData.tree.children || []);
        setFileTree(children);
        setChangedFiles(normalizeChangedEntries(treeData.porcelain || treeData.changedFiles));
      }
    } catch { /* failed to load */ }
    // Switch to IDE mode to show the files
    setMode('pro');
  }

  function handleCommand(actionId) {
    if (actionId === 'toggle-mode') setMode(m => m === 'simple' ? 'builder' : m === 'builder' ? 'pro' : 'simple');
    else if (actionId.startsWith('theme-')) {
      const t = actionId.replace('theme-', '');
      const normalized = applyTheme(t);
      setTheme(normalized);
      localStorage.setItem(THEME_KEY, normalized);
    }
    else if (actionId.startsWith('agent-')) {
      const a = actionId.replace('agent-', '');
      localStorage.setItem('soupz_agent', a);
      window.dispatchEvent(new StorageEvent('storage', { key: 'soupz_agent', newValue: a }));
    }
  }

  function changeTheme(t) {
    const normalized = applyTheme(t);
    setTheme(normalized);
    localStorage.setItem(THEME_KEY, normalized);
    setThemeOpen(false);
  }

  // Auth
  useEffect(() => {
    if (!isSupabaseConfigured()) {
      setAuthLoading(false);
      setUser({ id: 'local', email: 'local@soupz.app' });
      return;
    }

    async function upsertProfile(u) {
      if (!u || u.id === 'local') return;
      const metrics = readProfileMetricsSnapshot();
      const displayName = readPreferredDisplayName(u);
      try {
        await supabase
          .from('soupz_profiles')
          .upsert({
            id: u.id,
            display_name: displayName,
            avatar_url: u.user_metadata?.avatar_url || null,
            xp: metrics.xp,
            level: metrics.level,
            streak: metrics.streak,
            message_count: metrics.messageCount,
            agent_count: metrics.agentCount,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'id' });
      } catch (err) {
        console.error('Failed to sync profile:', err);
      }
    }

    async function hydrateProfileSettings(userId) {
      if (!userId) return;
      try {
        const { data, error } = await supabase
          .from('soupz_profiles')
          .select('settings')
          .eq('id', userId)
          .single();
        if (error || !data?.settings) return;
        applySyncedSettingsSnapshot(data.settings, { setMode, setTheme });
        settingsSyncRef.current = {
          hydratedUserId: userId,
          lastSerialized: JSON.stringify(readSyncedSettingsSnapshot()),
        };
      } catch (err) {
        console.error('Failed to hydrate profile settings:', err);
      }
    }

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      const curr = session?.user ?? null;
      console.log('Soupz Auth: Session loaded', curr ? `User: ${curr.email}` : 'No session');
      setUser(curr);
      if (curr) {
        await upsertProfile(curr);
        await hydrateProfileSettings(curr.id);
      }
      setAuthLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const curr = session?.user ?? null;
      console.log(`Soupz Auth: Event [${event}]`, curr ? `User: ${curr.email}` : 'No user');
      setUser(curr);
      if (curr && (event === 'SIGNED_IN' || event === 'USER_UPDATED')) {
        void upsertProfile(curr);
        if (event === 'SIGNED_IN') void hydrateProfileSettings(curr.id);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  // Periodically sync key local settings to soupz_profiles.settings for cross-device continuity.
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    if (!user || user.id === 'local') return;

    let cancelled = false;

    async function syncSettings() {
      const snapshot = readSyncedSettingsSnapshot();
      const serialized = JSON.stringify(snapshot);
      const alreadyHydrated = settingsSyncRef.current.hydratedUserId === user.id;
      if (alreadyHydrated && serialized === settingsSyncRef.current.lastSerialized) return;

      try {
        const metrics = readProfileMetricsSnapshot();
        await supabase
          .from('soupz_profiles')
          .upsert({
            id: user.id,
            settings: snapshot,
            xp: metrics.xp,
            level: metrics.level,
            streak: metrics.streak,
            message_count: metrics.messageCount,
            agent_count: metrics.agentCount,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'id' });

        if (!cancelled) {
          settingsSyncRef.current = {
            hydratedUserId: user.id,
            lastSerialized: serialized,
          };
        }
      } catch (err) {
        console.error('Failed to sync profile settings:', err);
      }
    }

    void syncSettings();
    const timer = setInterval(() => { void syncSettings(); }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user]);

  const checkSession = bundledDashboard && !pairingPage && path !== '/docs' && path !== '/terminal';
  const showPairing = pairingPage || (checkSession && needsPairing === true);
  const skipHealth = docsSite || showPairing || path === '/terminal';

  // Workspace health check + auto-fetch file tree for local connections
  useEffect(() => {
    if (skipHealth) return;
    let cancelled = false;
    async function check() {
      const h = await checkDaemonHealth();
      if (cancelled) return;
      setNeedsPairing(!!h.needsPairing);
      setWorkspaceOnline(h.online);
      if (h.online) {
        setWorkspaceMachine(h.machine);
        // Auto-fetch file tree when locally connected
        try {
          const root = activeWorkspaceRoot;
          const treeData = await getFileTree(root || undefined);
          if (treeData?.tree) {
            const children = Array.isArray(treeData.tree) ? treeData.tree : (treeData.tree.children || []);
            setFileTree(children);
            setChangedFiles(normalizeChangedEntries(treeData.porcelain || treeData.changedFiles));
          }
        } catch (err) {
          console.error('Failed to auto-fetch file tree:', err);
        }
      }
    }
    check();
    const id = setInterval(check, 8000);
    return () => { cancelled = true; clearInterval(id); };
  }, [activeWorkspaceRoot, skipHealth]);

  // Supabase relay
  useEffect(() => {
    if (!user || user.id === 'local') return;
    return subscribeToDaemon(user.id, handleWorkspaceResponse);
  }, [user]);

  function handleWorkspaceResponse(response) {
    if (response.type === 'FILE_TREE') {
      setFileTree(response.payload?.tree);
      setChangedFiles(normalizeChangedEntries(response.payload?.porcelain || response.payload?.changedFiles));
    }
    if (response.type === 'FILE_CHANGED') {
      const path = response.path;
      setChangedFiles(prev => normalizeChangedEntries([...prev, { path, type: 'M' }]));
    }
  }

  // Workspace interface object passed to components
  const workspace = {
    online: workspaceOnline,
    machine: workspaceMachine,
    activeFleet,
    rootPath: activeWorkspaceRoot || null,
    getRootPath() { return activeWorkspaceRoot || null; },
    async refreshTree() {
      try {
        const root = activeWorkspaceRoot;
        const treeData = await getFileTree(root || undefined);
        if (treeData?.tree) {
          const children = Array.isArray(treeData.tree) ? treeData.tree : (treeData.tree.children || []);
          setFileTree(children);
          setChangedFiles(normalizeChangedEntries(treeData.porcelain || treeData.changedFiles));
        }
      } catch (err) {
        console.error('Failed to auto-fetch file tree:', err);
      }
    },
    async sendPrompt(request, onChunk) {
      return sendAgentPrompt({ cwd: activeWorkspaceRoot || undefined, ...request }, user?.id, onChunk);
    },
    async readFile(path) {
      return readFile(path, user?.id, activeWorkspaceRoot);
    },
    async writeFile(path, content) {
      return writeFile(path, content, user?.id, activeWorkspaceRoot);
    },
    async runFile(path) {
      const { runFile } = await import('./lib/daemon.js');
      return runFile(path, user?.id, activeWorkspaceRoot);
    },
    async getDevServerUrl(cwd) {
      return getDevServerUrl(cwd);
    },
    async gitStatus() {
      return getGitStatus(null, user?.id, activeWorkspaceRoot);
    },
    async gitDiff() {
      return getGitDiff(null, user?.id, activeWorkspaceRoot);
    },
    async getGitFileVersion(filePath, ref = 'HEAD') {
      const { getGitFileVersion } = await import('./lib/daemon.js');
      return getGitFileVersion(filePath, ref, user?.id, activeWorkspaceRoot);
    },
    async gitStage(paths) {
      for (const p of paths) await gitStage(p, user?.id, activeWorkspaceRoot);
    },
    async gitCommit(message) {
      return gitCommit(message, user?.id, activeWorkspaceRoot);
    },
    async gitPush() {
      return gitPush(user?.id, activeWorkspaceRoot);
    },
    async listTerminals() {
      return listTerminals();
    },
    async killTerminal(id) {
      return killTerminalById(id);
    },
    async getOrderDetail(orderId) {
      return getOrderDetail(orderId);
    },
    async submitOrderInput(orderId, answers) {
      return submitOrderInput(orderId, answers);
    },
  };

  const routeLoader = (
    <div className="min-h-screen bg-bg-base flex items-center justify-center">
      <Loader2 size={16} className="text-text-faint animate-spin" />
    </div>
  );

  if (docsSite && path !== '/' && path !== '/docs') {
    return (
      <main className="min-h-screen bg-bg-base grid place-items-center p-6">
        <div className="max-w-sm space-y-4 text-text-sec">
          <h1 className="text-xl font-semibold text-text-pri">Open your workspace</h1>
          <p>Run <code className="text-accent">npx soupz-cli</code> in your project folder and open the address it prints.</p>
          <p>On your phone, scan the QR from <code>--lan</code> on trusted Wi-Fi or <code>--cloud</code> from anywhere.</p>
          <button className="text-accent" onClick={() => navigate('/docs')}>Read the docs</button>
        </div>
      </main>
    );
  }

  if (checkSession && needsPairing === null) return routeLoader;

  // AUTH GUARD: If not logged in and using Supabase, block internal routes
  const isAuthRequired = isSupabaseConfigured();
  const isInternalRoute = path !== '/' && path !== '/docs' && path !== '/connect' && path !== '/code' && path !== '/auth' && path !== '/core';
  
  if (isAuthRequired && !user && !authLoading && isInternalRoute) {
    return <AuthScreen supabase={supabase} onAuth={() => navigate('/dashboard')} />;
  }

  // /connect and /code routes
  if (showPairing) {
    return (
      <ErrorBoundary name="Connect Page">
        <Suspense fallback={routeLoader}>
          <ConnectPage getParam={getParam} navigate={navigate} onPaired={() => {
            setNeedsPairing(null);
            navigate('/dashboard', true);
          }} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // /terminal route (standalone terminal)
  if (path === '/terminal') {
    return (
      <ErrorBoundary name="Terminal Page">
        <Suspense fallback={routeLoader}><TerminalPage workspace={workspace} getParam={getParam} /></Suspense>
      </ErrorBoundary>
    );
  }

  // /core route (minimal orchestrator demo)
  if (path === '/core') {
    return (
      <div className="h-[100dvh] min-h-screen flex flex-col bg-bg-base overflow-hidden">
        <main className="flex-1 flex flex-col min-h-0 overflow-y-auto relative">
          {!workspaceOnline && !!localStorage.getItem('soupz_daemon_token') && (
            <WorkspaceOfflineBanner navigate={navigate} />
          )}
          <CoreConsole workspace={workspace} />
        </main>
        <StatusBar
          workspaceOnline={workspaceOnline}
          machine={workspaceMachine}
          mode="core"
          editorState={null}
          daemon={workspace}
          rootPath={activeWorkspaceRoot}
          devServerUrl={devServerUrl}
        />
      </div>
    );
  }

  // Default home site
  if (path === '/') {
    return (
      <ErrorBoundary name="Landing Page">
        <Suspense fallback={routeLoader}><LandingPage navigate={navigate} theme={theme} setTheme={setTheme} themes={THEMES} /></Suspense>
      </ErrorBoundary>
    );
  }

  // /docs route
  if (path === '/docs') {
    return (
      <ErrorBoundary name="Docs Page">
        <Suspense fallback={routeLoader}><DocsPage navigate={navigate} workspace={workspace} /></Suspense>
      </ErrorBoundary>
    );
  }

  // /profile route
  if (path === '/profile') {
    return (
      <ErrorBoundary name="Profile Page">
        <Suspense fallback={routeLoader}>
          <ProfilePage
            user={user}
            navigate={navigate}
            onSignOut={async () => {
              await supabase.auth.signOut();
              setUser(null);
              navigate('/');
            }}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // /admin route
  if (path === '/admin') {
    return (
      <ErrorBoundary name="Admin Page">
        <Suspense fallback={routeLoader}>
          <AdminPage user={user} navigate={navigate} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (authLoading) {
    return (
      <div className="min-h-[100dvh] min-h-screen bg-bg-base flex items-center justify-center">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center">
            <Terminal size={16} className="text-white" />
          </div>
          <Loader2 size={16} className="text-text-faint animate-spin" />
        </div>
      </div>
    );
  }

  const CurrentThemeIcon = THEMES.find(t => t.id === theme)?.icon || Moon;
  const dashboardSection = path === '/dashboard/chat'
    ? 'chat'
    : path === '/dashboard/build'
      ? 'build'
      : path === '/dashboard/code'
        ? 'code'
        : null;
  const isDashboardHome = path === '/dashboard';
  const statusMode = dashboardSection === 'chat' ? 'simple' : dashboardSection === 'build' ? 'builder' : dashboardSection === 'code' ? 'pro' : mode;

  return (
    <div className="h-[100dvh] min-h-screen flex flex-col bg-bg-base overflow-hidden">
      {/* Nav */}
      <nav className="max-lg:flex-wrap max-lg:gap-1 max-lg:px-2 max-lg:py-1 max-lg:pt-[calc(4px+env(safe-area-inset-top))] lg:h-[calc(56px+env(safe-area-inset-top))] lg:pt-[env(safe-area-inset-top)] bg-bg-surface/95 border-b border-border-subtle flex items-center px-4 gap-3 shrink-0 z-10 backdrop-blur-sm">
        {/* Logo */}
        <div className="flex items-center gap-2.5 mr-1 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0">
            <Terminal size={14} className="text-accent" />
          </div>
          <div className="hidden sm:flex flex-col leading-tight">
            <span className="text-text-pri font-ui font-semibold text-sm tracking-tight">Soupz</span>
            <span className="text-text-faint font-ui text-[10px] uppercase tracking-wider">Command Studio</span>
          </div>
        </div>

        {/* Mode / dashboard navigation */}
        {path.startsWith('/dashboard') ? (
          <div className="flex min-w-0 overflow-x-auto max-lg:order-last max-lg:w-full items-center gap-1 bg-bg-base rounded-xl p-1 border border-border-subtle">
            <ModeBtn active={isDashboardHome} onClick={() => navigate('/dashboard')} icon={<Layers size={12} />} label="Dashboard" />
            <ModeBtn active={dashboardSection === 'chat'} onClick={() => navigate('/dashboard/chat')} icon={<Layers size={12} />} label="Chat" />
            <ModeBtn active={dashboardSection === 'build'} onClick={() => navigate('/dashboard/build')} icon={<Sparkles size={12} />} label="Build" />
            <ModeBtn active={dashboardSection === 'code'} onClick={() => navigate('/dashboard/code')} icon={<Code2 size={12} />} label="Code" />
          </div>
        ) : (
          <div className="flex min-w-0 overflow-x-auto max-lg:order-last max-lg:w-full items-center gap-1 bg-bg-base rounded-xl p-1 border border-border-subtle">
            <ModeBtn active={mode === 'simple'} onClick={() => setMode('simple')} icon={<Layers size={12} />} label="Chat" />
            <ModeBtn active={mode === 'builder'} onClick={() => setMode('builder')} icon={<Sparkles size={12} />} label="Build" />
            <ModeBtn active={mode === 'pro'} onClick={() => setMode('pro')} icon={<Code2 size={12} />} label="Code" />
          </div>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Command Palette trigger */}
        <button
          onClick={() => setCmdPaletteOpen(true)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-text-faint hover:text-text-sec hover:bg-bg-elevated transition-all border border-border-subtle/70"
          title="Command Palette (Cmd+Shift+P)"
        >
          <Search size={13} />
          <span className="text-[11px] font-ui hidden md:inline">Search</span>
          <kbd className="text-[9px] font-mono text-text-faint bg-bg-elevated px-1 py-0.5 rounded border border-border-subtle hidden lg:inline">
            {navigator.platform?.includes('Mac') ? '⌘K' : 'Ctrl+K'}
          </kbd>
        </button>

        {/* Theme picker */}
        <div className="relative">
          <button
            onClick={() => setThemeOpen(o => !o)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-text-faint hover:text-text-sec hover:bg-bg-elevated transition-all border border-border-subtle/70"
            title="Change theme"
          >
            <CurrentThemeIcon size={13} />
          </button>
          {themeOpen && (
            <>
              <div className="fixed inset-0 z-[80]" onClick={() => setThemeOpen(false)} />
              <div className="absolute right-0 top-8 z-[90] bg-bg-surface border border-border-subtle rounded-lg shadow-soft overflow-hidden py-1 min-w-[140px]">
                {THEMES.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    onClick={() => changeTheme(id)}
                    className={cn(
                      'w-full flex items-center gap-2.5 px-3 py-1.5 text-xs font-ui transition-colors',
                      theme === id
                        ? 'text-accent bg-accent/5'
                        : 'text-text-sec hover:text-text-pri hover:bg-bg-elevated',
                    )}
                  >
                    <Icon size={12} />
                    {label}
                    {theme === id && <Check size={10} className="ml-auto text-accent" />}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Workspace status */}
        <WorkspaceStatus
          online={workspaceOnline}
          machine={workspaceMachine}
          navigate={navigate}
          onShowShare={() => setPairingModalOpen(true)}
        />

        {/* Admin Link (Authorized only) */}
        {(user?.id === 'local' || user?.user_metadata?.user_name === 'Soham-Prajapati' || user?.user_metadata?.preferred_username === 'Soham-Prajapati') && (
          <button
            onClick={() => navigate('/admin')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-bg-elevated border border-border-subtle text-text-sec hover:text-accent hover:border-accent/30 transition-all shadow-sm"
            title="Admin Command Center"
          >
            <Shield size={14} className="text-accent" />
            <span className="text-[11px] font-ui font-bold uppercase tracking-tight">Admin</span>
          </button>
        )}

        {/* User identity — click to open profile */}
        {user?.id && user.id !== 'local' && (
          <button
            onClick={() => navigate('/profile')}
            className="flex items-center gap-1.5 hover:bg-bg-elevated rounded-md px-1.5 py-1 transition-all cursor-pointer"
            title="View profile"
          >
            {user.user_metadata?.avatar_url ? (
              <img
                src={user.user_metadata.avatar_url}
                alt=""
                className="w-5 h-5 rounded-full border border-border-subtle"
              />
            ) : null}
            <span className="text-text-faint text-xs font-ui truncate max-w-24 hidden sm:block">
              {user.user_metadata?.full_name || user.user_metadata?.name || user.email}
            </span>
          </button>
        )}

        {/* Sign out */}
        {isSupabaseConfigured() && user?.id !== 'local' && (
          <button
            onClick={async () => {
              await supabase.auth.signOut();
              setUser(null);
              navigate('/');
            }}
            className="flex items-center gap-1 text-text-faint hover:text-text-sec text-xs font-ui transition-colors"
            title="Sign out"
          >
            <LogOut size={13} />
            <span className="hidden sm:block">Sign out</span>
          </button>
        )}
      </nav>

      {/* Main */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
        {!workspaceOnline && !!localStorage.getItem('soupz_daemon_token') && (
          <WorkspaceOfflineBanner navigate={navigate} />
        )}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {isDashboardHome ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto max-w-6xl grid gap-4 lg:grid-cols-3">
                <div className="lg:col-span-3 rounded-2xl border border-border-subtle bg-bg-surface p-6">
                  <p className="text-[11px] uppercase tracking-widest text-text-faint mb-2">Dashboard</p>
                  <h1 className="text-2xl font-semibold text-text-pri">Choose one workspace.</h1>
                  <p className="mt-2 text-sm text-text-sec max-w-2xl">Each page is now focused on a single job: chat for conversation, build for prompt-driven assembly, code for editor work. That keeps the UI easier to navigate and reduces clutter.</p>
                </div>
                <button onClick={() => navigate('/dashboard/chat')} className="rounded-2xl border border-border-subtle bg-bg-surface p-5 text-left hover:border-accent/30 hover:bg-bg-elevated transition-colors">
                  <p className="text-xs uppercase tracking-widest text-text-faint mb-2">Chat</p>
                  <h2 className="text-lg font-semibold text-text-pri">Conversation workspace</h2>
                  <p className="mt-2 text-sm text-text-sec">Open the lightweight chat page for prompts, answers, and quick task handling.</p>
                </button>
                <button onClick={() => navigate('/dashboard/build')} className="rounded-2xl border border-border-subtle bg-bg-surface p-5 text-left hover:border-accent/30 hover:bg-bg-elevated transition-colors">
                  <p className="text-xs uppercase tracking-widest text-text-faint mb-2">Build</p>
                  <h2 className="text-lg font-semibold text-text-pri">Project builder</h2>
                  <p className="mt-2 text-sm text-text-sec">Use the build page for prompt-driven generation without extra panels competing for space.</p>
                </button>
                <button onClick={() => navigate('/dashboard/code')} className="rounded-2xl border border-border-subtle bg-bg-surface p-5 text-left hover:border-accent/30 hover:bg-bg-elevated transition-colors">
                  <p className="text-xs uppercase tracking-widest text-text-faint mb-2">Code</p>
                  <h2 className="text-lg font-semibold text-text-pri">Editor workspace</h2>
                  <p className="mt-2 text-sm text-text-sec">Open the IDE view for files, git, terminal, and compare flows.</p>
                </button>
              </div>
            </div>
          ) : dashboardSection === 'chat' ? (
            <ErrorBoundary name="Dashboard Chat Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardChatPage
                  daemon={workspace}
                  filePaths={flattenedFilePaths}
                />
              </Suspense>
            </ErrorBoundary>
          ) : dashboardSection === 'build' ? (
            <ErrorBoundary name="Dashboard Build Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardBuildPage daemon={workspace} />
              </Suspense>
            </ErrorBoundary>
          ) : dashboardSection === 'code' ? (
            <ErrorBoundary name="Dashboard Pro Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardProPage
                  daemon={workspace}
                  fileTree={fileTree}
                  changedPaths={changedFiles}
                  onEditorStateChange={setEditorState}
                  theme={theme}
                  onOpenCommandPalette={() => setCmdPaletteOpen(true)}
                />
              </Suspense>
            </ErrorBoundary>
          ) : mode === 'simple' ? (
            <ErrorBoundary name="Dashboard Chat Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardChatPage
                  daemon={workspace}
                  filePaths={flattenedFilePaths}
                />
              </Suspense>
            </ErrorBoundary>
          ) : mode === 'builder' ? (
            <ErrorBoundary name="Dashboard Build Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardBuildPage daemon={workspace} />
              </Suspense>
            </ErrorBoundary>
          ) : (
            <ErrorBoundary name="Dashboard Pro Page">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center"><Loader2 size={16} className="text-text-faint animate-spin" /></div>}>
                <DashboardProPage
                  daemon={workspace}
                  fileTree={fileTree}
                  changedPaths={changedFiles}
                  onEditorStateChange={setEditorState}
                  theme={theme}
                  onOpenCommandPalette={() => setCmdPaletteOpen(true)}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      </main>

      {/* Command Palette */}
      {cmdPaletteOpen && (
        <ErrorBoundary name="Command Palette">
          <Suspense fallback={null}>
            <CommandPalette
              open={cmdPaletteOpen}
              onClose={() => setCmdPaletteOpen(false)}
              onAction={handleCommand}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Folder Picker (Cmd+O) */}
      {folderPickerOpen && (
        <ErrorBoundary name="Folder Picker">
          <Suspense fallback={null}>
            <FolderPicker
              open={folderPickerOpen}
              onClose={() => setFolderPickerOpen(false)}
              onSelect={handleOpenFolder}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Setup Wizard */}
      {setupOpen && (
        <ErrorBoundary name="Setup Wizard">
          <Suspense fallback={null}>
            <SetupWizard
              isOpen={setupOpen}
              onClose={handleSetupClose}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {pairingModalOpen && (
        <PairingCodeModal
          machineName={workspaceMachine}
          onClose={() => setPairingModalOpen(false)}
        />
      )}

      {/* VS Code-style Status Bar */}
      <StatusBar
        workspaceOnline={workspaceOnline}
        machine={workspaceMachine}
        mode={statusMode}
        editorState={editorState}
        daemon={workspace}
        rootPath={activeWorkspaceRoot}
        devServerUrl={devServerUrl}
      />

      {/* Onboarding Checklist (only on dashboard) */}
      <Suspense fallback={null}>
        {path === '/dashboard' && <OnboardingChecklist workspaceOnline={workspaceOnline} devServerUrl={devServerUrl} />}
      </Suspense>

      <KeyboardShortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <NotificationToast />
    </div>
  );
}

function ModeBtn({ active, onClick, icon, label }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex shrink-0 max-lg:grow justify-center items-center gap-1.5 px-2 lg:px-3 py-1.5 rounded-lg text-xs font-ui font-medium transition-all',
        active
          ? 'bg-accent/12 text-accent border border-accent/25'
          : 'text-text-faint hover:text-text-sec hover:bg-bg-elevated/60',
      )}
    >
      <span className="hidden sm:inline">{icon}</span>
      {label}
    </button>
  );
}

function WorkspaceStatus({ online, machine, navigate, onShowShare }) {
  return (
    <button
      type="button"
      onClick={() => {
        if (online) onShowShare?.();
        else navigate('/code');
      }}
      title={online
        ? `Click to show pairing code for ${machine || 'your machine'}`
        : 'Click to connect your machine'}
      className={cn(
        'flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-ui transition-all',
        online
          ? 'text-success bg-success/5 border border-success/15 hover:border-success/30 hover:text-success/90 cursor-pointer'
          : 'text-text-faint bg-bg-elevated border border-border-subtle hover:border-border-mid hover:text-text-sec cursor-pointer',
      )}
    >
      {online ? (
        <><Wifi size={11} /><span className="hidden sm:block">{machine || 'Connected'}</span></>
      ) : (
        <><WifiOff size={11} /><span className="hidden sm:block">Not connected</span></>
      )}
      {online && <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />}
    </button>
  );
}

function WorkspaceOfflineBanner({ navigate }) {
  return (
    <div className="bg-warning/5 border-b border-warning/15 px-4 py-2 flex items-center gap-3 text-xs font-ui">
      <WifiOff size={13} className="text-warning shrink-0" />
      <span className="text-text-sec">
        Not connected — run{' '}
        <code className="font-mono text-warning bg-warning/10 px-1 rounded">npx soupz-cli</code>
        {' '}in your terminal to start
      </span>
      <div className="ml-auto flex items-center gap-3 shrink-0">
        <button
          onClick={() => navigate('/')}
          className="text-text-faint hover:text-text-sec transition-colors"
        >
          View demo
        </button>
        <button
          onClick={() => navigate('/code')}
          className="text-accent hover:text-accent-hover transition-colors"
        >
          Connect
        </button>
      </div>
    </div>
  );
}
