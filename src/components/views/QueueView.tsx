import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { AIProvider, BEIConfig, UIMode } from '../../types';
import {
  BEIStatusResponse,
  BEITabDetail,
  checkBEIConnection,
  getBEIConfig,
  setBEIConfig,
  getBEIPayloads,
  cancelBEIGeneration,
  clearBEIAccountLimit,
  getBEIAccountPriorityOrder,
  setBEIAccountPriorityOrder,
  getTabAccountKey,
  sortTabsByPriorityOrder,
  formatDisplayEmail,
} from '../../services/beiService';
import { getActiveAIProvider, setActiveAIProvider } from '../../services/aiProviderService';
import { getApiKey } from '../../services/geminiService';
import { getOpenAIApiKey } from '../../services/openAIService';
import { getOpenCodeConfig } from '../../services/openCodeService';
import { getQuotaRecords, getQuotaSummary, QuotaUsageRecord } from '../../services/quotaTrackerService';

interface QueueViewProps {
  onNavigate: (mode: UIMode) => void;
}

interface BEIPayloadItem {
  jobId: string;
  target: string;
  status: 'dispatched' | 'tab_routed' | 'generating' | 'capturing_image' | 'payload_ready' | 'completed' | 'failed' | 'cancelled';
  updatedAt: number;
  createdAt: number;
  promptExcerpt: string;
  retrievalMethod?: string;
  imageFormat?: 'base64' | 'url' | 'none';
  imageSize?: number;
  srcUrl?: string;
  imageBase64?: string;
  tabUrl?: string;
  accountSlot?: number;
  chatName?: string;
  email?: string;
  tier?: string;
  error?: string;
  steps?: Array<{ step: string; detail: string; timestamp: number }>;
}

const ACTIVE_STATUSES = new Set(['dispatched', 'tab_routed', 'generating', 'capturing_image', 'payload_ready']);

const PROVIDER_OPTIONS: Array<{ id: AIProvider; label: string; icon: string; badge: string }> = [
  { id: 'bei', label: 'BEI Browser Tabs', icon: 'fa-globe', badge: 'No Key' },
  { id: 'google', label: 'Gemini API Key', icon: 'fa-key', badge: 'API' },
  { id: 'openai', label: 'OpenAI API Key', icon: 'fa-bolt', badge: 'API' },
  { id: 'opencode', label: 'OpenCode / Local', icon: 'fa-server', badge: 'URL' },
  { id: 'pollinations', label: 'Pollinations', icon: 'fa-wand-magic-sparkles', badge: 'Free' },
  { id: 'offline', label: 'Offline (Prompt)', icon: 'fa-file-lines', badge: 'Local' },
];

function maskKey(key?: string | null): string {
  if (!key || !key.trim()) return 'Not configured';
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function normalizeStatus(status: string): 'active' | 'completed' | 'failed' | 'cancelled' {
  if (ACTIVE_STATUSES.has(status)) return 'active';
  if (status === 'completed' || status === 'success') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  return 'failed';
}

const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const norm = normalizeStatus(status);
  const styles =
    norm === 'active'
      ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
      : norm === 'completed'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : norm === 'cancelled'
      ? 'bg-slate-700/60 text-slate-300 border-slate-600/60'
      : 'bg-rose-500/15 text-rose-300 border-rose-500/30';

  const label = status.replace(/_/g, ' ');
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider ${styles}`}>
      {norm === 'active' && <span className="w-1.5 h-1.5 rounded-full bg-purple-400 animate-pulse" />}
      {label}
    </span>
  );
};

export const QueueView: React.FC<QueueViewProps> = ({ onNavigate }) => {
  const [activeProvider, setActiveProviderState] = useState<AIProvider>(() => getActiveAIProvider());
  const [beiConfig, setBeiConfigState] = useState<BEIConfig>(() => getBEIConfig());
  const [priorityOrder, setPriorityOrder] = useState<string[]>(() => getBEIAccountPriorityOrder());
  const [beiStatus, setBeiStatus] = useState<BEIStatusResponse | null>(null);
  const [payloads, setPayloads] = useState<BEIPayloadItem[]>([]);
  const [apiRecords, setApiRecords] = useState<QuotaUsageRecord[]>(() => getQuotaRecords());
  const [quotaSummary, setQuotaSummary] = useState(() => getQuotaSummary());
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [resultFilter, setResultFilter] = useState<'all' | 'completed' | 'failed' | 'cancelled'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'bei' | 'api'>('all');
  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const showNotice = useCallback((msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 3200);
  }, []);

  const refreshAll = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true);
    try {
      setActiveProviderState(getActiveAIProvider());
      setBeiConfigState(getBEIConfig());
      setPriorityOrder(getBEIAccountPriorityOrder());
      setApiRecords(getQuotaRecords());
      setQuotaSummary(getQuotaSummary());

      const [statusResp, payloadResp] = await Promise.all([
        checkBEIConnection().catch(() => null),
        getBEIPayloads().catch(() => ({ success: false, payloads: [] })),
      ]);
      if (statusResp) setBeiStatus(statusResp);
      if (payloadResp && Array.isArray(payloadResp.payloads)) {
        setPayloads(payloadResp.payloads);
      }
    } finally {
      if (manual) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refreshAll(false);
    const handleConfigChange = () => {
      setBeiConfigState(getBEIConfig());
      setPriorityOrder(getBEIAccountPriorityOrder());
    };
    const handleProviderChange = () => setActiveProviderState(getActiveAIProvider());
    window.addEventListener('mythic_bei_config_changed', handleConfigChange);
    window.addEventListener('mythic_bei_priority_order_changed', handleConfigChange);
    window.addEventListener('mythic_ai_provider_changed', handleProviderChange);
    return () => {
      window.removeEventListener('mythic_bei_config_changed', handleConfigChange);
      window.removeEventListener('mythic_bei_priority_order_changed', handleConfigChange);
      window.removeEventListener('mythic_ai_provider_changed', handleProviderChange);
    };
  }, [refreshAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const pollId = setInterval(() => {
      refreshAll(false);
    }, 3000);
    return () => clearInterval(pollId);
  }, [autoRefresh, refreshAll]);

  // Tick every second when there are active jobs so elapsed timers update smoothly
  const activeJobs = useMemo(
    () => payloads.filter(p => ACTIVE_STATUSES.has(p.status)).sort((a, b) => a.createdAt - b.createdAt),
    [payloads]
  );

  useEffect(() => {
    if (activeJobs.length === 0) return;
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, [activeJobs.length]);

  const sortedTabs = useMemo(() => {
    return sortTabsByPriorityOrder(beiStatus?.tabs || [], priorityOrder);
  }, [beiStatus?.tabs, priorityOrder]);

  const nextTab = useMemo(() => {
    const now = Date.now();
    return sortedTabs.find(t => {
      if (beiConfig.target && t.target !== beiConfig.target) return false;
      if ((t as any).signedOut) return false;
      if (t.limitedUntil && t.limitedUntil > now) return false;
      return true;
    }) || sortedTabs[0] || null;
  }, [sortedTabs, beiConfig.target]);

  const geminiKey = getApiKey();
  const openAIKey = getOpenAIApiKey();
  const openCodeCfg = getOpenCodeConfig();

  const handleSelectProvider = (provider: AIProvider) => {
    setActiveAIProvider(provider);
    setActiveProviderState(provider);
    showNotice(`Active target switched to ${PROVIDER_OPTIONS.find(p => p.id === provider)?.label || provider}`);
  };

  const handleMovePriority = (idx: number, direction: 'up' | 'down') => {
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= sortedTabs.length) return;

    const reordered = [...sortedTabs];
    const tmp = reordered[idx];
    reordered[idx] = reordered[targetIdx];
    reordered[targetIdx] = tmp;

    const newOrder = reordered.map(t => getTabAccountKey(t));
    for (const k of priorityOrder) {
      if (!newOrder.includes(k)) newOrder.push(k);
    }

    setPriorityOrder(newOrder);
    setBEIAccountPriorityOrder(newOrder);
    const moved = reordered[targetIdx];
    showNotice(`Order updated: #${targetIdx + 1} is now ${moved.email ? formatDisplayEmail(moved.email) : `${moved.target} slot ${moved.accountSlot ?? 0}`}`);
  };

  const handleCycleTier = (tab: BEITabDetail) => {
    const email = (tab.email || '').trim().toLowerCase();
    if (!email) {
      showNotice('Account email not detected yet — reopen the tab and scan again.');
      return;
    }
    const current = beiConfig.tierOverrides?.[email] || 'auto';
    const nextTier: 'auto' | 'pro' | 'free' = current === 'auto' ? 'pro' : current === 'pro' ? 'free' : 'auto';
    const overrides = { ...(beiConfig.tierOverrides || {}), [email]: nextTier };
    setBEIConfig({ tierOverrides: overrides });
    setBeiConfigState(getBEIConfig());
    showNotice(`Tier override for ${formatDisplayEmail(email)} set to ${nextTier.toUpperCase()}`);
  };

  const handleToggleAutoRotate = () => {
    const next = beiConfig.autoRotateOnQuota === false;
    setBEIConfig({ autoRotateOnQuota: next });
    setBeiConfigState(getBEIConfig());
    showNotice(next ? 'Auto-failover on quota enabled' : 'Auto-failover on quota disabled');
  };

  const handleClearLimit = async (tab: BEITabDetail) => {
    const ok = await clearBEIAccountLimit(tab.email, tab.accountSlot);
    if (ok) {
      showNotice(`Cleared cooldown for ${tab.email ? formatDisplayEmail(tab.email) : `slot ${tab.accountSlot ?? 0}`}`);
      refreshAll(false);
    } else {
      showNotice('Could not clear cooldown — check BEI bridge connection.');
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setCancellingJobId(jobId);
    try {
      await cancelBEIGeneration(jobId);
      showNotice(`Cancellation sent for ${jobId.slice(0, 14)}…`);
      setTimeout(() => refreshAll(false), 400);
    } finally {
      setCancellingJobId(null);
    }
  };

  const combinedResults = useMemo(() => {
    const beiRows = payloads
      .filter(p => !ACTIVE_STATUSES.has(p.status))
      .map(p => ({
        id: p.jobId,
        source: 'bei' as const,
        timestamp: p.updatedAt || p.createdAt,
        status: normalizeStatus(p.status),
        rawStatus: p.status,
        title: p.promptExcerpt || '(No prompt excerpt)',
        routeLabel: `${p.target}${p.accountSlot !== undefined ? ` /u/${p.accountSlot}` : ''}${p.email ? ` • ${formatDisplayEmail(p.email)}` : ''}`,
        detail: p.chatName ? `Chat: ${p.chatName}` : p.retrievalMethod ? `Via ${p.retrievalMethod}` : '',
        error: p.error,
        preview: p.imageBase64 || (p.srcUrl && !p.srcUrl.startsWith('blob:') ? p.srcUrl : ''),
        metaRight: p.imageSize ? `${Math.round(p.imageSize / 1024)} KB` : '',
      }));

    const apiRows = apiRecords
      .filter(r => r.provider !== 'bei')
      .map(r => ({
        id: r.id,
        source: 'api' as const,
        timestamp: r.timestamp,
        status: r.status === 'success' ? ('completed' as const) : ('failed' as const),
        rawStatus: r.status,
        title: r.promptSnippet || `${r.provider} request`,
        routeLabel: `${r.provider.toUpperCase()} • ${r.model}`,
        detail: r.latencyMs ? `${(r.latencyMs / 1000).toFixed(1)}s` : '',
        error: r.errorMessage,
        preview: '',
        metaRight: r.estimatedCost > 0 ? `$${r.estimatedCost.toFixed(3)}` : 'Free',
      }));

    return [...beiRows, ...apiRows]
      .filter(row => sourceFilter === 'all' || row.source === sourceFilter)
      .filter(row => resultFilter === 'all' || row.status === resultFilter)
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [payloads, apiRecords, sourceFilter, resultFilter]);

  const completedCount = useMemo(
    () => payloads.filter(p => p.status === 'completed').length + apiRecords.filter(r => r.provider !== 'bei' && r.status === 'success').length,
    [payloads, apiRecords]
  );
  const failedCount = useMemo(
    () => payloads.filter(p => p.status === 'failed').length + apiRecords.filter(r => r.provider !== 'bei' && r.status !== 'success').length,
    [payloads, apiRecords]
  );

  // Keep `tick` used so elapsed timer re-renders cleanly
  void tick;

  return (
    <div className="flex-1 bg-slate-950 p-6 md:p-8 overflow-y-auto custom-scrollbar">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight flex items-center gap-3">
              <span className="w-9 h-9 rounded-xl bg-purple-600/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
                <i className="fa-solid fa-list-ol text-base" />
              </span>
              Queue &amp; Routing
            </h1>
            <p className="text-slate-400 text-sm mt-1">
              See which browser tab or API key runs next, reorder tab priority, and track active &amp; finished results.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setAutoRefresh(v => !v)}
              className={`px-3 py-2 rounded-lg text-xs font-bold border transition-colors flex items-center gap-2 cursor-pointer ${
                autoRefresh
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
              Live {autoRefresh ? 'ON' : 'OFF'}
            </button>
            <button
              onClick={() => refreshAll(true)}
              disabled={isRefreshing}
              className="px-3 py-2 rounded-lg text-xs font-bold bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <i className={`fa-solid fa-rotate ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={() => onNavigate('settings')}
              className="px-3 py-2 rounded-lg text-xs font-bold bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/30 text-purple-200 transition-colors flex items-center gap-2 cursor-pointer"
            >
              <i className="fa-solid fa-gear" />
              Settings
            </button>
          </div>
        </div>

        {feedback && (
          <div className="px-4 py-2.5 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-200 text-xs font-medium flex items-center gap-2">
            <i className="fa-solid fa-circle-info text-purple-400" />
            {feedback}
          </div>
        )}

        {/* Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Next Target</div>
            <div className="text-sm font-bold text-white mt-1.5 truncate">
              {activeProvider === 'bei'
                ? nextTab
                  ? nextTab.email
                    ? formatDisplayEmail(nextTab.email)
                    : `${nextTab.target} /u/${nextTab.accountSlot ?? 0}`
                  : beiStatus?.connected
                  ? 'No ready tab'
                  : 'BEI offline'
                : PROVIDER_OPTIONS.find(p => p.id === activeProvider)?.label || activeProvider}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              {activeProvider === 'bei'
                ? `${sortedTabs.length} tab(s) detected`
                : activeProvider === 'google'
                ? maskKey(geminiKey)
                : activeProvider === 'openai'
                ? maskKey(openAIKey)
                : activeProvider === 'opencode'
                ? openCodeCfg.baseUrl
                : 'No API key required'}
            </div>
          </div>

          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Active Queue</div>
            <div className="text-2xl font-black text-purple-300 mt-1">{activeJobs.length}</div>
            <div className="text-[11px] text-slate-400">
              {beiStatus?.activeJobsCount ?? 0} pending on bridge
            </div>
          </div>

          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Completed</div>
            <div className="text-2xl font-black text-emerald-400 mt-1">{completedCount}</div>
            <div className="text-[11px] text-slate-400">BEI + API tracked</div>
          </div>

          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Failed</div>
            <div className="text-2xl font-black text-rose-400 mt-1">{failedCount}</div>
            <div className="text-[11px] text-slate-400">
              Today API cost: ${quotaSummary.todayCost.toFixed(3)}
            </div>
          </div>
        </div>

        {/* Provider Switcher + API Key Status */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
              <i className="fa-solid fa-route text-purple-400" />
              Active Execution Source
            </h2>
            <span className="text-[11px] text-slate-400">Click to switch where new generations are sent</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {PROVIDER_OPTIONS.map(opt => {
              const selected = activeProvider === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => handleSelectProvider(opt.id)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    selected
                      ? 'bg-purple-600/20 border-purple-500 text-white shadow-lg shadow-purple-900/20'
                      : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <i className={`fa-solid ${opt.icon} text-xs ${selected ? 'text-purple-300' : 'text-slate-500'}`} />
                    <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${
                      selected ? 'bg-purple-500/30 text-purple-100' : 'bg-slate-800 text-slate-400'
                    }`}>
                      {opt.badge}
                    </span>
                  </div>
                  <div className="text-xs font-bold truncate">{opt.label}</div>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/80">
            <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
              <span className="text-xs text-slate-400 flex items-center gap-2">
                <i className="fa-solid fa-key text-amber-400 text-[10px]" />
                Gemini API Key
              </span>
              <span className={`text-[11px] font-mono font-bold ${geminiKey ? 'text-emerald-300' : 'text-slate-500'}`}>
                {maskKey(geminiKey)}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
              <span className="text-xs text-slate-400 flex items-center gap-2">
                <i className="fa-solid fa-bolt text-sky-400 text-[10px]" />
                OpenAI API Key
              </span>
              <span className={`text-[11px] font-mono font-bold ${openAIKey ? 'text-emerald-300' : 'text-slate-500'}`}>
                {maskKey(openAIKey)}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80 gap-2">
              <span className="text-xs text-slate-400 flex items-center gap-2 shrink-0">
                <i className="fa-solid fa-server text-purple-400 text-[10px]" />
                OpenCode URL
              </span>
              <span className="text-[11px] font-mono text-slate-300 truncate">{openCodeCfg.baseUrl}</span>
            </div>
          </div>
        </div>

        {/* BEI Tab Priority Order */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
                <i className="fa-solid fa-layer-group text-purple-400" />
                BEI Tab Priority Order
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  beiStatus?.connected
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                }`}>
                  {beiStatus?.connected ? 'Connected' : 'Disconnected'}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Reorder tabs to control which account BEI tries first. Changes sync immediately with Project Settings.
              </p>
            </div>
            <button
              onClick={handleToggleAutoRotate}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer shrink-0 ${
                beiConfig.autoRotateOnQuota !== false
                  ? 'bg-purple-500/15 border-purple-500/40 text-purple-200'
                  : 'bg-slate-950 border-slate-800 text-slate-400'
              }`}
            >
              Auto-failover: {beiConfig.autoRotateOnQuota !== false ? 'ON' : 'OFF'}
            </button>
          </div>

          {sortedTabs.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-slate-950/60 border border-dashed border-slate-800 text-slate-400 text-sm">
              <i className="fa-solid fa-globe text-slate-600 text-2xl mb-2 block" />
              No live BEI browser tabs detected.
              <div className="text-xs text-slate-500 mt-1">
                Open a Gemini or ChatGPT tab with the MythicFrame BEI extension enabled.
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {sortedTabs.map((tab, idx) => {
                const emailKey = (tab.email || '').trim().toLowerCase();
                const overrideTier = emailKey ? beiConfig.tierOverrides?.[emailKey] : undefined;
                const displayTier = (overrideTier && overrideTier !== 'auto' ? overrideTier : tab.tier || 'auto').toUpperCase();
                const isLimited = Boolean(tab.limitedUntil && tab.limitedUntil > Date.now());
                const isSignedOut = Boolean((tab as any).signedOut);
                const isNext = nextTab?.tabId === tab.tabId && activeProvider === 'bei';

                return (
                  <div
                    key={`${tab.target}-${tab.tabId}-${idx}`}
                    className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-colors ${
                      isNext
                        ? 'bg-purple-950/30 border-purple-500/50'
                        : 'bg-slate-950/60 border-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black shrink-0 ${
                        isNext ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-300'
                      }`}>
                        #{idx + 1}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-white truncate">
                            {tab.email ? formatDisplayEmail(tab.email) : `${tab.target === 'chatgpt' ? 'ChatGPT' : 'Gemini'} Tab`}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                            {tab.target === 'gemini' ? `/u/${tab.accountSlot ?? 0}` : `tab:${tab.tabId}`}
                          </span>
                          <button
                            onClick={() => handleCycleTier(tab)}
                            title="Click to cycle tier override: Auto -> Pro -> Free"
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border cursor-pointer ${
                              displayTier === 'PRO' || displayTier === 'ADVANCED'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : displayTier === 'FREE'
                                ? 'bg-slate-800 text-slate-300 border-slate-700'
                                : 'bg-slate-900 text-slate-400 border-slate-700'
                            }`}
                          >
                            {displayTier}{overrideTier && overrideTier !== 'auto' ? ' *' : ''}
                          </button>
                          {isNext && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-500/25 text-purple-200 border border-purple-400/40">
                              NEXT
                            </span>
                          )}
                          {isSignedOut && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                              Signed Out
                            </span>
                          )}
                          {isLimited && (
                            <button
                              onClick={() => handleClearLimit(tab)}
                              title="Click to clear rate-limit cooldown"
                              className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 cursor-pointer"
                            >
                              Limited ({Math.ceil((tab.limitedUntil! - Date.now()) / 60000)}m) • Clear
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">
                          {tab.title || tab.url}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => handleMovePriority(idx, 'up')}
                        disabled={idx === 0}
                        title="Move up"
                        className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center"
                      >
                        <i className="fa-solid fa-arrow-up text-xs" />
                      </button>
                      <button
                        onClick={() => handleMovePriority(idx, 'down')}
                        disabled={idx === sortedTabs.length - 1}
                        title="Move down"
                        className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center"
                      >
                        <i className="fa-solid fa-arrow-down text-xs" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Active / Queued Jobs */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h2 className="text-sm font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <i className="fa-solid fa-spinner text-purple-400" />
            Active Jobs ({activeJobs.length})
          </h2>
          {activeJobs.length === 0 ? (
            <div className="py-6 text-center rounded-xl bg-slate-950/50 border border-slate-800/80 text-slate-500 text-xs">
              Queue is idle. Active jobs will appear here with live progress and cancel controls.
            </div>
          ) : (
            <div className="space-y-2">
              {activeJobs.map(job => {
                const lastStep = job.steps && job.steps.length > 0 ? job.steps[job.steps.length - 1] : null;
                return (
                  <div
                    key={job.jobId}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-950/70 border border-purple-500/30"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge status={job.status} />
                        <span className="text-[11px] font-mono text-slate-400">{job.jobId.slice(0, 16)}</span>
                        <span className="text-[11px] text-purple-300 font-semibold">
                          {job.target}{job.accountSlot !== undefined ? ` /u/${job.accountSlot}` : ''}
                          {job.email ? ` • ${formatDisplayEmail(job.email)}` : ''}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {formatDuration(Date.now() - job.createdAt)}
                        </span>
                      </div>
                      <div className="text-sm text-white truncate">{job.promptExcerpt || 'Generating…'}</div>
                      {lastStep && (
                        <div className="text-[11px] text-slate-400 truncate">
                          {lastStep.step}: {lastStep.detail}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => handleCancelJob(job.jobId)}
                      disabled={cancellingJobId === job.jobId}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {cancellingJobId === job.jobId ? 'Cancelling…' : 'Cancel'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Results Tracker */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
              <i className="fa-solid fa-clock-rotate-left text-purple-400" />
              Results History ({combinedResults.length})
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg overflow-hidden border border-slate-800 bg-slate-950">
                {(['all', 'bei', 'api'] as const).map(src => (
                  <button
                    key={src}
                    onClick={() => setSourceFilter(src)}
                    className={`px-2.5 py-1 text-[11px] font-bold uppercase cursor-pointer ${
                      sourceFilter === src ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {src === 'bei' ? 'BEI Tabs' : src === 'api' ? 'API Keys' : 'All'}
                  </button>
                ))}
              </div>
              <div className="flex rounded-lg overflow-hidden border border-slate-800 bg-slate-950">
                {(['all', 'completed', 'failed', 'cancelled'] as const).map(st => (
                  <button
                    key={st}
                    onClick={() => setResultFilter(st)}
                    className={`px-2.5 py-1 text-[11px] font-bold capitalize cursor-pointer ${
                      resultFilter === st ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {combinedResults.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-slate-950/50 border border-slate-800/80 text-slate-500 text-xs">
              No matching results yet.
            </div>
          ) : (
            <div className="space-y-2 max-h-[520px] overflow-y-auto custom-scrollbar pr-1">
              {combinedResults.slice(0, 100).map(row => (
                <div
                  key={`${row.source}-${row.id}`}
                  className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-950/60 border border-slate-800/80 hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {row.preview ? (
                      <img
                        src={row.preview}
                        alt="Result preview"
                        className="w-12 h-12 rounded-lg object-cover border border-slate-700 shrink-0 bg-slate-900"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg border border-slate-800 bg-slate-900 flex items-center justify-center shrink-0 text-slate-600">
                        <i className={`fa-solid ${row.source === 'bei' ? 'fa-globe' : 'fa-key'} text-sm`} />
                      </div>
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge status={row.rawStatus} />
                        <span className="text-[11px] font-semibold text-slate-300">{row.routeLabel}</span>
                        {row.detail && <span className="text-[11px] text-slate-500">{row.detail}</span>}
                      </div>
                      <div className="text-xs text-slate-200 break-words leading-relaxed max-w-3xl">{row.title}</div>
                      {row.error && (
                        <div className="text-[11px] text-rose-300/90 break-words">{row.error}</div>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0 space-y-1">
                    <div className="text-[11px] text-slate-400">{formatRelativeTime(row.timestamp)}</div>
                    {row.metaRight && <div className="text-[10px] font-mono text-slate-500">{row.metaRight}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default QueueView;
