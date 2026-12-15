/**
 * ============================================================
 * 【模块说明】Antigravity 可视化管理面板（src/components/AntigravityPanel.tsx）
 * 【核心职责】
 *   1. 顶部状态与运行控制：插件挂载状态、agy 版本、传输模式、权限策略、全局代理。
 *   2. 多账号池可视化：主/备用账号健康态、Gemini + Claude 5h/7d 配额进度条、
 *      首选切换、单卡查配额、可视化 OAuth 登录引导弹窗、代理内联编辑与冷却清理。
 *   3. 可用模型目录速览：折叠基础模型卡片，一键「立即使用」切换对话模型。
 *   4. 底部可插拔路径条：点击打开插件目录 / 数据目录。
 * 【设计规范】Antigravity 2.0 浅色极简桌面风格：#FFFFFF / #F8F9FA / #ECECEE / #18181B。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  AntigravityAccount,
  AntigravityFamilyCooldown,
  AntigravityLoginStatus,
  AntigravityModelFamily,
  AntigravityQuotaBucket,
  AntigravityQuotaSnapshot,
  AntigravityState,
  PiShellApi,
} from '../types/pi';
import { ProviderIcon } from './ProviderIcons';

export interface AntigravityPanelProps {
  /** 状态变更后同步给父级（App 用于刷新顶栏 AGY 入口） */
  onStateChange?: (state: AntigravityState) => void;
  /** 点击模型「立即使用」时切换当前会话模型（返回 false 时保留弹窗并展示错误反馈） */
  onSelectModel?: (provider: string, modelId: string) => void | boolean | Promise<void | boolean>;
  /** 刷新 Antigravity 模型目录后同步刷新 Pi 可用模型列表 */
  onRefreshPiModels?: () => Promise<void>;
  /** 启停插件后同步刷新 Pi 会话、模型列表与顶栏状态 */
  onPluginToggled?: (state: AntigravityState) => void | Promise<void>;
}

function getShellBridge(): Partial<PiShellApi> | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.piShell;
}

function getErrorMessage(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err);
  msg = msg
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  return msg || '操作失败';
}

function formatQuotaPercent(value: number): string {
  if (!Number.isFinite(value)) return '0%';
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

function formatCompactDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天 ${remHours}h` : `${days}天`;
}

function formatResetCountdown(resetsAt: string | null, now: number): string {
  if (!resetsAt) return '重置时间未知';
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return '重置时间未知';
  const diff = target - now;
  if (diff <= 0) return '即将重置';
  const totalMinutes = Math.ceil(diff / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m 后重置`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) {
    return minutes > 0 ? `${hours}h ${minutes}m 后重置` : `${hours}h 后重置`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天 ${remHours}h 后重置` : `${days}天 后重置`;
}

function formatContextLabel(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${Math.max(1, Math.round(tokens / 1_000_000))}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

function formatShortTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const date = new Date(ts);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function quotaTone(percent: number): { bar: string; text: string } {
  if (percent >= 50) return { bar: 'bg-emerald-500', text: 'text-emerald-600' };
  if (percent >= 15) return { bar: 'bg-amber-500', text: 'text-amber-600' };
  return { bar: 'bg-rose-500', text: 'text-rose-600' };
}

function activeCooldownEntries(
  account: AntigravityAccount,
  now: number,
): Array<{ family: AntigravityModelFamily; cooldown: AntigravityFamilyCooldown }> {
  const out: Array<{ family: AntigravityModelFamily; cooldown: AntigravityFamilyCooldown }> = [];
  for (const family of ['gemini', 'claude'] as const) {
    const cooldown = account.cooldowns?.[family];
    if (cooldown && cooldown.until > now) out.push({ family, cooldown });
  }
  return out;
}

function hasAnyCooldownEntry(account: AntigravityAccount): boolean {
  return Boolean(account.cooldowns?.gemini || account.cooldowns?.claude);
}

interface AccountHealth {
  label: string;
  className: string;
  title?: string;
}

function buildSuggestedBackupAlias(accounts: AntigravityAccount[]): string {
  const used = new Set(accounts.map((account) => account.alias.trim().toLowerCase()));
  let index = Math.max(2, accounts.filter((account) => !account.isPrimary).length + 1);
  let candidate = `备用号 ${index}`;
  while (used.has(candidate.toLowerCase())) {
    index += 1;
    candidate = `备用号 ${index}`;
  }
  return candidate;
}

function getAccountHealth(account: AntigravityAccount, now: number): AccountHealth {
  if (!account.enabled) {
    return {
      label: '已停用',
      className: 'bg-zinc-100 text-zinc-500 border-zinc-200',
    };
  }
  if (account.tosIsolated) {
    return {
      label: 'TOS 已隔离',
      className: 'bg-rose-50 text-rose-700 border-rose-200',
      title: account.tosIsolationReason || '触发 TOS 违规熔断，请确认后点击「清冷却」恢复',
    };
  }
  if (account.authRequired) {
    return {
      label: '需登录',
      className: 'bg-orange-50 text-orange-700 border-orange-200',
      title: '账号凭据需要重新登录授权',
    };
  }
  const cooling = activeCooldownEntries(account, now);
  if (cooling.length > 0) {
    const maxUntil = Math.max(...cooling.map((item) => item.cooldown.until));
    const families = cooling
      .map((item) => (item.family === 'gemini' ? 'Gemini' : 'Claude'))
      .join('/');
    return {
      label: `冷却中 · 剩 ${formatCompactDuration(maxUntil - now)}`,
      className: 'bg-amber-50 text-amber-700 border-amber-200',
      title: `${families} 模型族冷却中：${cooling
        .map(
          (item) =>
            `${item.family === 'gemini' ? 'Gemini' : 'Claude'}（${item.cooldown.reason}）`,
        )
        .join('；')}`,
    };
  }
  return {
    label: '可用',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  };
}

/** 单条 5h/7d 配额进度条 */
const QuotaBar: React.FC<{
  windowLabel: string;
  bucket?: AntigravityQuotaBucket;
  now: number;
}> = ({ windowLabel, bucket, now }) => {
  if (!bucket) {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-zinc-500">{windowLabel}</span>
          <span className="text-[10.5px] text-zinc-400">—</span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-zinc-200/60" />
        <div className="text-[9.5px] text-zinc-400">暂无数据</div>
      </div>
    );
  }
  const tone = quotaTone(bucket.remainingPercent);
  const width = Math.max(0, Math.min(100, bucket.remainingPercent));
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-zinc-500">{windowLabel}</span>
        <span className={`text-[10.5px] font-mono font-semibold ${tone.text}`}>
          {formatQuotaPercent(bucket.remainingPercent)}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-200/70 overflow-hidden">
        <div
          className={`h-full rounded-full ${tone.bar} transition-[width] duration-300`}
          style={{ width: `${width}%` }}
        />
      </div>
      <div className="text-[9.5px] text-zinc-400 truncate">
        {formatResetCountdown(bucket.resetsAt, now)}
      </div>
    </div>
  );
};

/** 单个模型族（Gemini / Claude）配额双栏 */
const QuotaFamilyColumn: React.FC<{
  family: AntigravityModelFamily;
  familyLabel: string;
  snapshot?: AntigravityQuotaSnapshot;
  now: number;
}> = ({ family, familyLabel, snapshot, now }) => {
  const familyBuckets = snapshot?.buckets.filter((b) => b.family === family) ?? [];
  const fiveHour = familyBuckets.find((b) => b.window === '5h');
  const weekly = familyBuckets.find((b) => b.window === '7d');
  const hasAny = Boolean(fiveHour || weekly);
  return (
    <div className="rounded-lg bg-[#F8F9FA] border border-[#F1F2F4] p-2.5 space-y-2 flex-1 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-700">{familyLabel}</span>
        {!snapshot && <span className="text-[10px] text-zinc-400">未查询</span>}
      </div>
      {!snapshot ? (
        <div className="space-y-1.5">
          <div className="h-1.5 w-full rounded-full bg-zinc-200/60" />
          <div className="h-1.5 w-full rounded-full bg-zinc-200/60" />
          <div className="text-[10px] text-zinc-400">尚未查询，点击查配额</div>
        </div>
      ) : snapshot.buckets.length === 0 ? (
        <div className="text-[10px] text-zinc-400 leading-relaxed">
          {snapshot.ok ? '尚未查询，点击查配额' : '上次查询失败，点击查配额重试'}
        </div>
      ) : (
        <>
          <QuotaBar windowLabel="5 小时滚动" bucket={fiveHour} now={now} />
          <QuotaBar windowLabel="7 天周额度" bucket={weekly} now={now} />
        </>
      )}
      {snapshot && !snapshot.ok && hasAny && (
        <div className="text-[9.5px] text-amber-600 truncate" title={snapshot.error}>
          上次刷新异常
        </div>
      )}
      {snapshot && !snapshot.ok && !hasAny && snapshot.buckets.length === 0 && snapshot.error && (
        <div className="text-[9.5px] text-rose-500 line-clamp-2" title={snapshot.error}>
          {snapshot.error}
        </div>
      )}
    </div>
  );
};

interface AccountCardProps {
  account: AntigravityAccount;
  now: number;
  preferredByFamily: Partial<Record<AntigravityModelFamily, string>>;
  healthyAvailableCount: number;
  busyKeys: Record<string, boolean>;
  onToggleEnabled: (account: AntigravityAccount, nextEnabled: boolean) => Promise<boolean>;
  onRefreshQuota: (account: AntigravityAccount) => Promise<void>;
  onOpenLogin: (account: AntigravityAccount) => void | Promise<void>;
  onSetPreferred: (
    account: AntigravityAccount,
    family: AntigravityModelFamily,
    nextAccountId: string | null,
  ) => Promise<void>;
  onClearCooldown: (account: AntigravityAccount) => Promise<void>;
  onSaveProxy: (account: AntigravityAccount, proxyUrl: string) => Promise<boolean>;
  onClearProxy: (account: AntigravityAccount) => Promise<boolean>;
  onRemoveAccount: (account: AntigravityAccount) => Promise<void>;
}

const AccountCard: React.FC<AccountCardProps> = ({
  account,
  now,
  preferredByFamily,
  healthyAvailableCount,
  busyKeys,
  onToggleEnabled,
  onRefreshQuota,
  onOpenLogin,
  onSetPreferred,
  onClearCooldown,
  onSaveProxy,
  onClearProxy,
  onRemoveAccount,
}) => {
  const [isProxyOpen, setIsProxyOpen] = useState(false);
  const [proxyDraft, setProxyDraft] = useState('');
  const [proxyDirty, setProxyDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const isBusy = (key: string) => Boolean(busyKeys[`${key}:${account.id}`]);
  const busyToggle = isBusy('toggle');
  const busyQuota = isBusy('quota');
  const busyPreferred = isBusy('preferred');
  const busyClear = isBusy('clear');
  const busyProxy = isBusy('proxy');
  const busyRemove = isBusy('remove');

  const health = getAccountHealth(account, now);
  const coolingActive = activeCooldownEntries(account, now).length > 0;
  const showClearCooldown =
    coolingActive ||
    hasAnyCooldownEntry(account) ||
    account.tosIsolated ||
    Boolean(account.lastError);
  const isOnlyHealthyAvailable =
    account.enabled &&
    !account.authRequired &&
    !account.tosIsolated &&
    healthyAvailableCount <= 1;

  const geminiPreferred = preferredByFamily.gemini === account.id;
  const claudePreferred = preferredByFamily.claude === account.id;

  const handleProxyOpenToggle = () => {
    if (isProxyOpen) {
      setIsProxyOpen(false);
      setProxyDirty(false);
      return;
    }
    setProxyDraft(account.proxyUrl && !account.proxyUrl.includes('***') ? account.proxyUrl : '');
    setProxyDirty(false);
    setIsProxyOpen(true);
  };

  const handleSaveProxy = async () => {
    const value = proxyDraft.trim();
    if (!value || !proxyDirty) return;
    const ok = await onSaveProxy(account, value);
    if (ok) {
      setIsProxyOpen(false);
      setProxyDirty(false);
      setProxyDraft('');
    }
  };

  const handleClearProxy = async () => {
    const ok = await onClearProxy(account);
    if (ok) {
      setIsProxyOpen(false);
      setProxyDirty(false);
      setProxyDraft('');
    }
  };

  const handleDeleteClick = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmDelete(false);
      }, 3000);
      return;
    }
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmDelete(false);
    void onRemoveAccount(account);
  };

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
        account.enabled
          ? 'border-[#ECECEE] bg-white'
          : 'border-[#F1F2F4] bg-[#FAFAFB]'
      }`}
    >
      {/* 头部：别名 / 邮箱 / 健康状态 / 启停开关 */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`text-[13px] font-semibold truncate ${
                account.enabled ? 'text-[#18181B]' : 'text-zinc-500'
              }`}
              title={account.alias}
            >
              {account.alias}
            </span>
            {account.isPrimary && (
              <span className="px-1.5 py-[1px] rounded-md bg-zinc-100 text-zinc-600 border border-zinc-200 text-[10px] font-medium">
                本机主账号
              </span>
            )}
            <span
              className={`px-1.5 py-[1px] rounded-full border text-[10px] font-medium ${health.className}`}
              title={health.title || health.label}
            >
              {health.label}
            </span>
          </div>
          <div className="text-[11px] text-zinc-400 flex items-center gap-2 min-w-0">
            {account.email && (
              <span className="truncate max-w-[220px]" title={account.email}>
                {account.email}
              </span>
            )}
            <span className="font-mono text-[10px] text-zinc-400/90">{account.id}</span>
          </div>
          {(account.lastError || account.tosIsolationReason) && (
            <div
              className="text-[10.5px] text-rose-500/90 truncate max-w-[430px]"
              title={account.lastError || account.tosIsolationReason}
            >
              {account.lastError || account.tosIsolationReason}
            </div>
          )}
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={account.enabled}
          disabled={busyToggle || isOnlyHealthyAvailable}
          onClick={() => {
            if (isOnlyHealthyAvailable) return;
            void onToggleEnabled(account, !account.enabled);
          }}
          className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
            account.enabled ? 'bg-[#18181B]' : 'bg-zinc-300'
          }`}
          title={
            isOnlyHealthyAvailable
              ? '至少需保留 1 个已登录且未隔离的可用账号'
              : account.enabled
                ? '停用该账号'
                : '启用该账号'
          }
        >
          <span
            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
              account.enabled ? 'translate-x-[17px]' : 'translate-x-[3px]'
            }`}
          />
        </button>
      </div>

      {/* 5h & 7d 配额进度条区：Gemini + Claude 双栏 */}
      <div className="flex items-stretch gap-2">
        <QuotaFamilyColumn
          family="gemini"
          familyLabel="Gemini"
          snapshot={account.lastQuota}
          now={now}
        />
        <QuotaFamilyColumn
          family="claude"
          familyLabel="Claude"
          snapshot={account.lastQuota}
          now={now}
        />
      </div>

      {/* 底部操作栏 */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busyPreferred}
            onClick={() =>
              void onSetPreferred(account, 'gemini', geminiPreferred ? null : account.id)
            }
            className={`h-7 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              geminiPreferred
                ? 'bg-indigo-900 text-white border-indigo-900 hover:bg-indigo-800'
                : 'bg-white text-zinc-600 border-zinc-200 hover:bg-zinc-50 hover:text-zinc-900'
            }`}
            title={
              geminiPreferred
                ? '再次点击恢复 Gemini 默认选中顺序'
                : '将 Gemini 模型族首选账号设为当前账号'
            }
          >
            Gemini 首选
          </button>
          <button
            type="button"
            disabled={busyPreferred}
            onClick={() =>
              void onSetPreferred(account, 'claude', claudePreferred ? null : account.id)
            }
            className={`h-7 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              claudePreferred
                ? 'bg-indigo-900 text-white border-indigo-900 hover:bg-indigo-800'
                : 'bg-white text-zinc-600 border-zinc-200 hover:bg-zinc-50 hover:text-zinc-900'
            }`}
            title={
              claudePreferred
                ? '再次点击恢复 Claude 默认选中顺序'
                : '将 Claude 模型族首选账号设为当前账号'
            }
          >
            Claude 首选
          </button>
        </div>

        <div className="flex items-center gap-1 flex-wrap justify-end">
          <button
            type="button"
            disabled={busyQuota}
            onClick={() => void onRefreshQuota(account)}
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-white border border-zinc-200 hover:bg-zinc-50 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            title="查询该账号 5 小时滚动与 7 天周配额"
          >
            {busyQuota && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>查配额</span>
          </button>
          <button
            type="button"
            onClick={() => void onOpenLogin(account)}
            className="h-7 px-2 rounded-md bg-white border border-zinc-200 hover:bg-zinc-50 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 transition-colors cursor-pointer"
            title="打开可视化 OAuth 官方登录引导"
          >
            登录 / 重登
          </button>
          <button
            type="button"
            onClick={handleProxyOpenToggle}
            className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
              isProxyOpen
                ? 'bg-zinc-100 border-zinc-300 text-zinc-900'
                : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
            }`}
            title={account.proxyUrl ? `已配置代理：${account.proxyUrl}` : '为该账号设置独立代理'}
          >
            <span>代理</span>
            {account.proxyUrl && <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />}
          </button>
          {showClearCooldown && (
            <button
              type="button"
              disabled={busyClear}
              onClick={() => void onClearCooldown(account)}
              className="h-7 px-2 rounded-md bg-amber-50 border border-amber-200 hover:bg-amber-100 text-[11px] font-medium text-amber-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title="清除该账号的模型族冷却、TOS 隔离与错误摘要"
            >
              清冷却
            </button>
          )}
          {!account.isPrimary && (
            <button
              type="button"
              disabled={busyRemove}
              onClick={handleDeleteClick}
              className={`h-7 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                confirmDelete
                  ? 'bg-rose-600 border-rose-600 text-white hover:bg-rose-700'
                  : 'bg-white border-zinc-200 text-zinc-500 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600'
              }`}
              title={confirmDelete ? '再次点击确认删除该备用账号' : '删除该备用账号'}
            >
              {confirmDelete ? '确认删除？' : '删除'}
            </button>
          )}
        </div>
      </div>

      {/* 内联代理编辑条 */}
      {isProxyOpen && (
        <div className="pt-2.5 border-t border-[#F1F2F4] flex items-center gap-1.5">
          <input
            type="text"
            value={proxyDraft}
            onChange={(e) => {
              setProxyDraft(e.target.value);
              setProxyDirty(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSaveProxy();
            }}
            placeholder={
              account.proxyUrl
                ? `当前：${account.proxyUrl}（输入新地址替换）`
                : 'http://127.0.0.1:7890（留空继承全局/系统代理）'
            }
            className="flex-1 min-w-0 h-7 px-2 rounded-md border border-zinc-200 bg-white text-[11px] font-mono text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
          />
          <button
            type="button"
            disabled={busyProxy || !proxyDirty || !proxyDraft.trim()}
            onClick={() => void handleSaveProxy()}
            className="h-7 px-2 rounded-md bg-[#18181B] hover:bg-zinc-800 text-white text-[11px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            保存
          </button>
          {account.proxyUrl && (
            <button
              type="button"
              disabled={busyProxy}
              onClick={() => void handleClearProxy()}
              className="h-7 px-2 rounded-md bg-white border border-zinc-200 hover:bg-zinc-50 text-[11px] text-zinc-600 cursor-pointer disabled:opacity-50"
            >
              清除
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setIsProxyOpen(false);
              setProxyDirty(false);
            }}
            className="h-7 px-2 rounded-md text-[11px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
          >
            取消
          </button>
        </div>
      )}
    </div>
  );
};

interface LoginDialogState {
  accountId: string;
  accountAlias: string;
  status: AntigravityLoginStatus;
  authUrl: string | null;
  message?: string;
  email?: string | null;
  codeInput: string;
  submitting: boolean;
  submitError?: string;
  copied: boolean;
}

const LOGIN_STATUS_TEXT: Record<AntigravityLoginStatus, string> = {
  starting: '正在启动官方登录进程…',
  awaiting_code: '请在浏览器完成 Google 授权，然后粘贴授权码或回调 URL',
  completing: '正在提交授权码并完成登录…',
  success: '登录成功',
  error: '登录失败',
  cancelled: '已取消登录',
};

export const AntigravityPanel: React.FC<AntigravityPanelProps> = ({
  onStateChange,
  onSelectModel,
  onRefreshPiModels,
  onPluginToggled,
}) => {
  const [state, setState] = useState<AntigravityState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});

  // 配置区局部状态
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [configProxyDraft, setConfigProxyDraft] = useState('');
  const [configProxyDirty, setConfigProxyDirty] = useState(false);
  const configProxyDirtyRef = useRef(false);
  const [isRefreshingAllQuota, setIsRefreshingAllQuota] = useState(false);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);
  const [isTogglingPlugin, setIsTogglingPlugin] = useState(false);

  // 新增备用账号内联表单
  const [showAddForm, setShowAddForm] = useState(false);
  const [addAlias, setAddAlias] = useState('');
  const [addProxy, setAddProxy] = useState('');
  const [isAddingAccount, setIsAddingAccount] = useState(false);

  // 可视化 OAuth 登录弹窗
  const [loginDialog, setLoginDialog] = useState<LoginDialogState | null>(null);
  const loginDialogRef = useRef<LoginDialogState | null>(null);
  loginDialogRef.current = loginDialog;

  const feedbackTimerRef = useRef<number | null>(null);
  const loginCloseTimerRef = useRef<number | null>(null);
  const onStateChangeRef = useRef(onStateChange);
  const stateSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      if (loginCloseTimerRef.current !== null) window.clearTimeout(loginCloseTimerRef.current);
    };
  }, []);

  const showFeedback = useCallback((type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, 4000);
  }, []);

  const handleCloseLoginDialog = useCallback(async (cancelProcess = true) => {
    const dlg = loginDialogRef.current;
    loginDialogRef.current = null;
    if (loginCloseTimerRef.current !== null) {
      window.clearTimeout(loginCloseTimerRef.current);
      loginCloseTimerRef.current = null;
    }
    setLoginDialog(null);
    if (
      dlg &&
      cancelProcess &&
      (dlg.status === 'starting' ||
        dlg.status === 'awaiting_code' ||
        dlg.status === 'completing')
    ) {
      try {
        await getShellBridge()?.cancelAntigravityLogin?.(dlg.accountId);
      } catch {
        // 忽略取消异常
      }
    }
  }, []);

  const applyState = useCallback((next: AntigravityState) => {
    setState(next);
    onStateChangeRef.current?.(next);
    const activeLogin = next.activeLogin;
    if (
      activeLogin &&
      (activeLogin.status === 'starting' ||
        activeLogin.status === 'awaiting_code' ||
        activeLogin.status === 'completing')
    ) {
      setLoginDialog((prev) => {
        if (prev) return prev;
        const alias =
          next.accounts.find((account) => account.id === activeLogin.accountId)?.alias ??
          activeLogin.accountId;
        return {
          accountId: activeLogin.accountId,
          accountAlias: alias,
          status: activeLogin.status,
          authUrl: activeLogin.authUrl ?? null,
          message: activeLogin.message,
          email: activeLogin.email ?? null,
          codeInput: '',
          submitting: false,
          copied: false,
        };
      });
    }
    if (!configProxyDirtyRef.current) {
      const nextProxy = next.config.proxyUrl || '';
      setConfigProxyDraft(nextProxy.includes('***') ? '' : nextProxy);
      setConfigProxyDirty(false);
    }
  }, []);

  /** 写操作成功后同步递增序号，防止先前在途的旧只读响应覆盖最新写入结果 */
  const applyWriteState = useCallback(
    (next: AntigravityState) => {
      stateSeqRef.current += 1;
      applyState(next);
    },
    [applyState],
  );

  const refreshState = useCallback(
    async (silent = false): Promise<AntigravityState | null> => {
      const bridge = getShellBridge();
      if (!bridge?.getAntigravityState) {
        if (!silent && mountedRef.current) {
          setLoadError('当前环境未提供 Antigravity 桥接');
          setIsLoading(false);
        }
        return null;
      }
      const seq = ++stateSeqRef.current;
      if (!silent) setIsLoading(true);
      try {
        const next = await bridge.getAntigravityState();
        if (!mountedRef.current || seq !== stateSeqRef.current) return null;
        applyState(next);
        setLoadError(null);
        return next;
      } catch (err) {
        if (!silent && mountedRef.current && seq === stateSeqRef.current) {
          setLoadError(getErrorMessage(err));
        }
        return null;
      } finally {
        if (!silent && mountedRef.current && seq === stateSeqRef.current) {
          setIsLoading(false);
        }
      }
    },
    [applyState],
  );

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  // OAuth 登录弹窗打开时在捕获阶段拦截 Escape，只清理登录弹窗而不误关外层设置弹窗
  const loginDialogOpen = Boolean(loginDialog);
  useEffect(() => {
    if (!loginDialogOpen) return;
    const handleEscapeCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      void handleCloseLoginDialog(true);
    };
    window.addEventListener('keydown', handleEscapeCapture, true);
    return () => window.removeEventListener('keydown', handleEscapeCapture, true);
  }, [loginDialogOpen, handleCloseLoginDialog]);

  // 订阅主进程推送的可视化登录状态
  useEffect(() => {
    const bridge = getShellBridge();
    const unsubscribe = bridge?.onAntigravityLoginEvent?.((ev) => {
      setLoginDialog((prev) => {
        if (!prev || prev.accountId !== ev.accountId) return prev;
        return {
          ...prev,
          status: ev.status,
          authUrl: ev.authUrl !== undefined ? ev.authUrl : prev.authUrl,
          message: ev.message !== undefined ? ev.message : prev.message,
          email: ev.email !== undefined ? ev.email : prev.email,
          submitting: ev.status === 'completing' ? false : prev.submitting,
          submitError: ev.status === 'error' ? ev.message || prev.submitError : undefined,
        };
      });
      if (ev.status === 'success') {
        showFeedback('success', ev.email ? `登录成功：${ev.email}` : '登录成功，账号凭据已更新');
        void refreshState(true);
        if (loginCloseTimerRef.current !== null) window.clearTimeout(loginCloseTimerRef.current);
        loginCloseTimerRef.current = window.setTimeout(() => {
          loginCloseTimerRef.current = null;
          setLoginDialog((prev) => (prev && prev.accountId === ev.accountId ? null : prev));
        }, 1200);
      } else if (ev.status === 'error' || ev.status === 'cancelled') {
        void refreshState(true);
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [refreshState, showFeedback]);

  const setBusyKey = (key: string, busy: boolean) => {
    setBusyKeys((prev) => {
      const next = { ...prev };
      if (busy) next[key] = true;
      else delete next[key];
      return next;
    });
  };

  const openPath = async (targetPath?: string) => {
    if (!targetPath) return;
    try {
      await getShellBridge()?.openPathInExplorer?.(targetPath);
    } catch {
      // 忽略打开目录异常
    }
  };

  const handleUpdateConfig = async (
    patch: {
      transport?: 'acp' | 'cli';
      permissionMode?: 'follow' | 'skip' | 'auto' | 'accept-edits' | 'plan';
      proxyUrl?: string;
    },
    successText?: string,
  ): Promise<AntigravityState | null> => {
    if (isSavingConfig) return null;
    setIsSavingConfig(true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.updateAntigravityConfig) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.updateAntigravityConfig(patch);
      applyWriteState(next);
      if (successText) showFeedback('success', successText);
      return next;
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
      return null;
    } finally {
      setIsSavingConfig(false);
    }
  };

  const resetConfigProxyDraft = (next: AntigravityState) => {
    configProxyDirtyRef.current = false;
    setConfigProxyDirty(false);
    const proxy = next.config.proxyUrl || '';
    setConfigProxyDraft(proxy.includes('***') ? '' : proxy);
  };

  const handleSaveConfigProxy = async () => {
    const value = configProxyDraft.trim();
    if (!value || !configProxyDirty) return;
    const next = await handleUpdateConfig(
      { proxyUrl: value },
      '全局代理已保存',
    );
    if (next) resetConfigProxyDraft(next);
  };

  const handleClearConfigProxy = async () => {
    const next = await handleUpdateConfig({ proxyUrl: '' }, '已清除全局代理');
    if (next) resetConfigProxyDraft(next);
  };

  const handleRefreshAllQuota = async () => {
    if (isRefreshingAllQuota) return;
    setIsRefreshingAllQuota(true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.refreshAntigravityQuota) throw new Error('Antigravity 桥接不可用');
      const res = await bridge.refreshAntigravityQuota();
      applyWriteState(res.state);
      const failed = res.results.filter((item) => !item.ok);
      if (res.results.length === 0) {
        showFeedback('error', '没有已启用的账号可查询配额');
      } else if (failed.length === 0) {
        showFeedback('success', `已刷新 ${res.results.length} 个账号的配额`);
      } else {
        showFeedback(
          'error',
          `${res.results.length - failed.length}/${res.results.length} 个账号配额刷新成功，其余失败`,
        );
      }
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setIsRefreshingAllQuota(false);
    }
  };

  const handleRefreshModels = async () => {
    if (isRefreshingModels) return;
    setIsRefreshingModels(true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.refreshAntigravityModels) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.refreshAntigravityModels();
      applyWriteState(next);
      // 等待插件侧 fs.watch 150ms 防抖重新注册模型完成后再同步 Pi 可用模型列表
      await new Promise<void>((resolve) => window.setTimeout(resolve, 220));
      try {
        await onRefreshPiModels?.();
      } catch {
        // 刷新 Pi 下拉模型失败不覆盖已成功的目录刷新
      }
      showFeedback('success', `模型目录已刷新（${next.catalog.models.length} 个基础模型）`);
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setIsRefreshingModels(false);
    }
  };

  const handleAddAccount = async () => {
    if (isAddingAccount) return;
    const alias = addAlias.trim();
    if (!alias) {
      showFeedback('error', '账号别名不能为空');
      return;
    }
    if (
      state?.accounts.some(
        (account) => account.alias.trim().toLowerCase() === alias.toLowerCase(),
      )
    ) {
      showFeedback('error', `账号别名「${alias}」已存在，请更换其他别名`);
      return;
    }
    setIsAddingAccount(true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.addAntigravityAccount) throw new Error('Antigravity 桥接不可用');
      const proxyUrl = addProxy.trim();
      const res = await bridge.addAntigravityAccount({
        alias,
        ...(proxyUrl ? { proxyUrl } : {}),
      });
      applyWriteState(res.state);
      setAddAlias('');
      setAddProxy('');
      setShowAddForm(false);
      showFeedback('success', `已创建备用账号「${res.account.alias}」，请点击登录完成授权`);
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setIsAddingAccount(false);
    }
  };

  const handleToggleEnabled = async (
    account: AntigravityAccount,
    nextEnabled: boolean,
  ): Promise<boolean> => {
    const key = `toggle:${account.id}`;
    if (busyKeys[key]) return false;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.updateAntigravityAccount) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.updateAntigravityAccount({
        id: account.id,
        enabled: nextEnabled,
      });
      applyWriteState(next);
      showFeedback(
        'success',
        nextEnabled ? `已启用账号「${account.alias}」` : `已停用账号「${account.alias}」`,
      );
      return true;
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
      return false;
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleRefreshAccountQuota = async (account: AntigravityAccount) => {
    const key = `quota:${account.id}`;
    if (busyKeys[key]) return;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.refreshAntigravityQuota) throw new Error('Antigravity 桥接不可用');
      const res = await bridge.refreshAntigravityQuota(account.id);
      applyWriteState(res.state);
      const target = res.results.find((item) => item.accountId === account.id);
      if (target?.ok) {
        showFeedback('success', `账号「${account.alias}」配额已更新`);
      } else {
        showFeedback(
          'error',
          `账号「${account.alias}」配额查询失败：${target?.error || '未知错误'}`,
        );
      }
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleSetPreferred = async (
    account: AntigravityAccount,
    family: AntigravityModelFamily,
    nextAccountId: string | null,
  ): Promise<void> => {
    const key = `preferred:${account.id}`;
    if (busyKeys[key]) return;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.setAntigravityPreferred) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.setAntigravityPreferred(family, nextAccountId);
      applyWriteState(next);
      const familyLabel = family === 'gemini' ? 'Gemini' : 'Claude';
      showFeedback(
        'success',
        nextAccountId
          ? `已将「${account.alias}」设为 ${familyLabel} 首选`
          : `已恢复 ${familyLabel} 默认顺序`,
      );
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleClearCooldown = async (account: AntigravityAccount) => {
    const key = `clear:${account.id}`;
    if (busyKeys[key]) return;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.clearAntigravityCooldown) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.clearAntigravityCooldown(account.id);
      applyWriteState(next);
      showFeedback('success', `已清除「${account.alias}」的冷却与错误状态`);
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleSaveAccountProxy = async (
    account: AntigravityAccount,
    proxyUrl: string,
  ): Promise<boolean> => {
    const key = `proxy:${account.id}`;
    if (busyKeys[key]) return false;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.updateAntigravityAccount) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.updateAntigravityAccount({ id: account.id, proxyUrl });
      applyWriteState(next);
      showFeedback('success', `已更新「${account.alias}」的独立代理`);
      return true;
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
      return false;
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleClearAccountProxy = async (account: AntigravityAccount): Promise<boolean> => {
    const key = `proxy:${account.id}`;
    if (busyKeys[key]) return false;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.updateAntigravityAccount) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.updateAntigravityAccount({ id: account.id, clearProxy: true });
      applyWriteState(next);
      showFeedback('success', `已清除「${account.alias}」的独立代理`);
      return true;
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
      return false;
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleRemoveAccount = async (account: AntigravityAccount): Promise<void> => {
    const key = `remove:${account.id}`;
    if (busyKeys[key]) return;
    setBusyKey(key, true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.removeAntigravityAccount) throw new Error('Antigravity 桥接不可用');
      const next = await bridge.removeAntigravityAccount(account.id);
      applyWriteState(next);
      showFeedback('success', `已删除备用账号「${account.alias}」`);
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setBusyKey(key, false);
    }
  };

  const handleOpenLogin = async (account: AntigravityAccount) => {
    if (loginCloseTimerRef.current !== null) {
      window.clearTimeout(loginCloseTimerRef.current);
      loginCloseTimerRef.current = null;
    }
    setLoginDialog({
      accountId: account.id,
      accountAlias: account.alias,
      status: 'starting',
      authUrl: null,
      message: '正在启动官方 agy 登录进程…',
      codeInput: '',
      submitting: false,
      copied: false,
    });
    try {
      const bridge = getShellBridge();
      if (!bridge?.startAntigravityLogin) throw new Error('Antigravity 桥接不可用');
      const res = await bridge.startAntigravityLogin(account.id);
      if (res.state) applyWriteState(res.state);
      if (!res.ok) {
        setLoginDialog((prev) =>
          prev && prev.accountId === account.id
            ? {
                ...prev,
                status: 'error',
                message: res.error || '启动登录失败',
                submitError: res.error || '启动登录失败',
              }
            : prev,
        );
      }
    } catch (err) {
      const message = getErrorMessage(err);
      setLoginDialog((prev) =>
        prev && prev.accountId === account.id
          ? { ...prev, status: 'error', message, submitError: message }
          : prev,
      );
    }
  };

  const handleSubmitLoginCode = async () => {
    if (!loginDialog) return;
    const accountId = loginDialog.accountId;
    const clean = loginDialog.codeInput.trim();
    if (!clean) return;
    setLoginDialog((prev) =>
      prev && prev.accountId === accountId
        ? { ...prev, submitting: true, submitError: undefined }
        : prev,
    );
    try {
      const bridge = getShellBridge();
      if (!bridge?.submitAntigravityLoginCode) throw new Error('Antigravity 桥接不可用');
      const res = await bridge.submitAntigravityLoginCode(accountId, clean);
      if (!res.ok) {
        setLoginDialog((prev) =>
          prev && prev.accountId === accountId
            ? { ...prev, submitting: false, submitError: res.error || '提交授权码失败' }
            : prev,
        );
        return;
      }
      setLoginDialog((prev) =>
        prev && prev.accountId === accountId
          ? {
              ...prev,
              submitting: false,
              codeInput: '',
              status: 'completing',
              message: '授权码已提交，正在完成登录…',
              submitError: undefined,
            }
          : prev,
      );
    } catch (err) {
      setLoginDialog((prev) =>
        prev && prev.accountId === accountId
          ? { ...prev, submitting: false, submitError: getErrorMessage(err) }
          : prev,
      );
    }
  };

  const handleCopyAuthUrl = async () => {
    const url = loginDialog?.authUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // 剪贴板不可用时仍然展示提示，用户可手动选中复制
    }
    setLoginDialog((prev) => (prev ? { ...prev, copied: true } : prev));
    window.setTimeout(() => {
      setLoginDialog((prev) => (prev ? { ...prev, copied: false } : prev));
    }, 1800);
  };

  const handleOpenAuthUrl = async () => {
    const url = loginDialog?.authUrl;
    if (!url) return;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      const message = '授权链接格式无效，已拒绝打开';
      setLoginDialog((prev) =>
        prev ? { ...prev, submitError: message } : prev,
      );
      showFeedback('error', message);
      return;
    }
    if (parsed.protocol !== 'https:') {
      const message = '已拒绝打开非 HTTPS 授权链接，请重新发起登录';
      setLoginDialog((prev) =>
        prev ? { ...prev, submitError: message } : prev,
      );
      showFeedback('error', message);
      return;
    }
    try {
      const res = await getShellBridge()?.openExternalUrl?.(parsed.toString());
      if (res && !res.success && res.error) {
        setLoginDialog((prev) =>
          prev ? { ...prev, submitError: `打开浏览器失败：${res.error}` } : prev,
        );
      }
    } catch (err) {
      setLoginDialog((prev) =>
        prev ? { ...prev, submitError: `打开浏览器失败：${getErrorMessage(err)}` } : prev,
      );
    }
  };

  const handleTogglePlugin = async (nextEnabled: boolean) => {
    if (isTogglingPlugin) return;
    setIsTogglingPlugin(true);
    try {
      const bridge = getShellBridge();
      if (!bridge?.setAntigravityEnabled) {
        throw new Error('当前环境不支持插件启停');
      }
      const res = await bridge.setAntigravityEnabled(nextEnabled);
      applyWriteState(res.state);
      if (!res.ok) {
        showFeedback('error', res.error || (nextEnabled ? '启用插件失败' : '关闭插件失败'));
        return;
      }
      await onPluginToggled?.(res.state);
      if (nextEnabled) {
        showFeedback(
          'success',
          res.reloaded
            ? 'Antigravity 插件已启用并完成内核热重载，模型列表已同步'
            : 'Antigravity 插件已写入配置，将在当前对话空闲或重连后生效',
        );
      } else {
        showFeedback(
          'success',
          res.reloaded
            ? 'Antigravity 插件已关闭，后台进程已停止（账号与配置已保留，可随时重新开启）'
            : '已保存关闭状态，将在当前回复结束后卸载插件',
        );
      }
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    } finally {
      setIsTogglingPlugin(false);
    }
  };

  const handleUseModel = async (modelId: string) => {
    if (!onSelectModel) {
      showFeedback('error', '当前环境不支持切换模型');
      return;
    }
    try {
      const ok = await onSelectModel('antigravity', modelId);
      if (ok === false) {
        showFeedback(
          'error',
          '切换模型失败，请确认 Antigravity 账号健康且该模型可用后重试',
        );
      }
    } catch (err) {
      showFeedback('error', getErrorMessage(err));
    }
  };

  if (isLoading && !state) {
    return (
      <div className="flex-1 flex items-center justify-center py-16 text-zinc-400">
        <Loader2 className="w-4 h-4 animate-spin mr-2" />
        <span className="text-[12.5px]">正在读取 Antigravity 运行状态…</span>
      </div>
    );
  }

  if (loadError && !state) {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-[12.5px] text-rose-700 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }

  if (!state || (!state.installed && !state.availableOnDisk)) {
    return (
      <div className="flex-1 flex items-center justify-center py-16 text-zinc-400">
        <span className="text-[12.5px]">Antigravity 插件未挂载或已被移除</span>
      </div>
    );
  }

  if (!state.installed && state.availableOnDisk) {
    return (
      <div className="flex-1 overflow-y-auto px-6 pt-5 pb-6 space-y-4 bg-white">
        {feedback && (
          <div
            className={`rounded-lg border px-3 py-2 text-[12px] flex items-start gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-50/80 border-emerald-200 text-emerald-700'
                : 'bg-rose-50/80 border-rose-200 text-rose-700'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span className="flex-1 min-w-0 break-words">{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="p-0.5 rounded text-current/60 hover:text-current cursor-pointer shrink-0"
              title="关闭提示"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="rounded-xl border border-[#ECECEE] bg-[#FAFAFB] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className="opacity-60">
                <ProviderIcon providerId="antigravity" className="w-8 h-8" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-[14px] font-semibold text-[#18181B]">Antigravity 插件已关闭</h3>
                  <span className="px-1.5 py-[1px] rounded-full bg-zinc-200/80 text-zinc-600 text-[10px] font-medium">
                    已停用
                  </span>
                </div>
                <p className="text-[12px] text-zinc-500 leading-relaxed">
                  当前不加载任何 Antigravity 模型、不拉起 agy 后台进程、也不占用顶栏空间；你之前配置的账号与偏好均安全保留在本地目录。
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap pt-1">
            <button
              type="button"
              disabled={isTogglingPlugin}
              onClick={() => void handleTogglePlugin(true)}
              data-antigravity-plugin-toggle="true"
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-60"
            >
              {isTogglingPlugin && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>启用 Antigravity 插件</span>
            </button>
            {state.pluginPath && (
              <button
                type="button"
                onClick={() => void openPath(state.pluginPath)}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] text-zinc-600 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>打开插件目录</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const healthyAvailableCount = state.accounts.filter(
    (account) => account.enabled && !account.authRequired && !account.tosIsolated,
  ).length;

  const catalogSourceText =
    state.catalog.source === 'live'
      ? `官方实时${state.catalog.fetchedAt ? ` · ${formatShortTime(state.catalog.fetchedAt)}` : ''}`
      : state.catalog.source === 'cache'
        ? `本地缓存${state.catalog.fetchedAt ? ` · ${formatShortTime(state.catalog.fetchedAt)}` : ''}`
        : '内置兜底目录';

  return (
    <div className="flex-1 overflow-y-auto px-6 pt-4 pb-6 space-y-4 bg-white">
      {/* 轻量操作反馈条 */}
      {feedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-[12px] flex items-start gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-700'
              : 'bg-rose-50/80 border-rose-200 text-rose-700'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          )}
          <span className="flex-1 min-w-0 break-words">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 rounded text-current/60 hover:text-current cursor-pointer shrink-0"
            title="关闭提示"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 1. 顶部状态与快捷控制卡 */}
      <div className="rounded-xl border border-[#ECECEE] bg-white p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <ProviderIcon providerId="antigravity" className="w-7 h-7" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="text-[14px] font-semibold text-[#18181B] tracking-tight">
                  Antigravity
                </h3>
                <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-medium text-emerald-700">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  已启用
                </span>
                <span
                  className="px-1.5 py-[1px] rounded-md bg-[#F8F9FA] border border-[#ECECEE] text-[10px] font-mono text-zinc-500"
                  title={state.agyBin || '未解析到 agy 可执行文件'}
                >
                  {state.agyVersion ? `agy v${state.agyVersion}` : 'agy 就绪'}
                </span>
              </div>
              <div
                className="text-[10.5px] text-zinc-400 font-mono truncate max-w-[360px]"
                title={state.agyBin}
              >
                {state.agyBin || '未解析到 agy 可执行文件'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={isTogglingPlugin}
              onClick={() => void handleTogglePlugin(false)}
              data-antigravity-plugin-toggle="true"
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 text-[11.5px] font-medium text-rose-600 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              title="关闭 Antigravity 插件：停止后台进程、隐藏顶栏入口并卸载模型（保留账号配置，可随时在设置中重新启用）"
            >
              {isTogglingPlugin && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>关闭插件</span>
            </button>
            <button
              type="button"
              disabled={isRefreshingAllQuota}
              onClick={() => void handleRefreshAllQuota()}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              title="顺序刷新全部已启用账号的 5h/7d 配额"
            >
              {isRefreshingAllQuota ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>刷新全部配额</span>
            </button>
            <button
              type="button"
              disabled={isRefreshingModels}
              onClick={() => void handleRefreshModels()}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] font-medium text-zinc-700 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              title="调用官方 agy models 刷新并折叠模型目录"
            >
              {isRefreshingModels ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>刷新模型</span>
            </button>
            <button
              type="button"
              onClick={() => void openPath(state.pluginPath)}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] font-medium text-zinc-700 transition-colors cursor-pointer"
              title={state.pluginPath || '插件目录'}
            >
              <FolderOpen className="w-3 h-3" />
              <span>插件目录</span>
            </button>
          </div>
        </div>

        <div className="border-t border-[#F1F2F4] pt-3 space-y-2.5">
          {/* 传输模式 */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[12px] font-medium text-zinc-700 w-16 shrink-0">传输模式</span>
            <div className="inline-flex items-center p-[2px] rounded-lg bg-[#F4F4F5]">
              {(
                [
                  { id: 'acp' as const, label: 'ACP 持久通道' },
                  { id: 'cli' as const, label: 'CLI 短进程' },
                ]
              ).map((item) => {
                const active = state.config.transport === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isSavingConfig}
                    onClick={() => {
                      if (active) return;
                      void handleUpdateConfig(
                        { transport: item.id },
                        `传输模式已切换为 ${item.id === 'acp' ? 'ACP 持久通道' : 'CLI 短进程'}`,
                      );
                    }}
                    className={`h-7 px-2.5 rounded-md text-[11.5px] transition-all cursor-pointer disabled:opacity-60 ${
                      active
                        ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-zinc-500 hover:text-zinc-900'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <span className="text-[10.5px] text-zinc-400 flex-1 text-right hidden sm:block">
              修改后立即写入 config.json
            </span>
          </div>

          {/* 权限策略 */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[12px] font-medium text-zinc-700 w-16 shrink-0">权限策略</span>
            <div className="flex items-center gap-2 flex-1 min-w-[260px] flex-wrap">
              <select
                value={state.config.permissionMode}
                disabled={isSavingConfig}
                onChange={(e) => {
                  const value = e.target.value as
                    | 'follow'
                    | 'skip'
                    | 'auto'
                    | 'accept-edits'
                    | 'plan';
                  void handleUpdateConfig(
                    { permissionMode: value },
                    `权限策略已保存为 ${value}`,
                  );
                }}
                className="h-7 px-2 rounded-lg border border-zinc-200 bg-white text-[11.5px] text-zinc-800 focus:outline-none focus:border-zinc-400 disabled:opacity-60 cursor-pointer"
                title="Antigravity 实际权限模式"
              >
                <option value="follow">跟随 Pi 安全模式（推荐）</option>
                <option value="skip">skip（全自动）</option>
                <option value="auto">auto（安全护栏）</option>
                <option value="accept-edits">accept-edits（仅编辑）</option>
                <option value="plan">plan（只读）</option>
              </select>
              <span className="text-[10.5px] text-zinc-400 leading-snug">
                受 Pi /mode plan/guard 上限约束，不会越权
              </span>
            </div>
          </div>

          {/* 全局代理 */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[12px] font-medium text-zinc-700 w-16 shrink-0">全局代理</span>
            <div className="flex items-center gap-1.5 flex-1 min-w-[260px]">
              <input
                type="text"
                value={configProxyDraft}
                onChange={(e) => {
                  setConfigProxyDraft(e.target.value);
                  setConfigProxyDirty(true);
                  configProxyDirtyRef.current = true;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveConfigProxy();
                }}
                placeholder={
                  state.config.proxyUrl
                    ? `当前：${state.config.proxyUrl}（输入新地址替换）`
                    : 'http://127.0.0.1:7890（留空继承系统/终端代理）'
                }
                className="flex-1 min-w-0 h-7 px-2 rounded-lg border border-zinc-200 bg-white text-[11.5px] font-mono text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
              />
              <button
                type="button"
                disabled={isSavingConfig || !configProxyDirty || !configProxyDraft.trim()}
                onClick={() => void handleSaveConfigProxy()}
                className="h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                保存
              </button>
              {(state.config.proxyUrl || configProxyDraft) && (
                <button
                  type="button"
                  disabled={isSavingConfig}
                  onClick={() => void handleClearConfigProxy()}
                  className="h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-600 transition-colors cursor-pointer disabled:opacity-50"
                >
                  清除
                </button>
              )}
            </div>
            <span className="text-[10.5px] text-zinc-400 w-full">
              未设置账号级代理时统一走此代理；留空自动继承系统 / 终端代理
            </span>
          </div>
        </div>
      </div>

      {/* 2. 多账号池可视化卡片区 */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold text-[#18181B]">多账号池</h3>
            <span className="px-1.5 py-[1px] rounded-full bg-[#F4F4F5] border border-[#ECECEE] text-[10.5px] font-mono text-zinc-600">
              {state.accounts.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (showAddForm) {
                setShowAddForm(false);
                setAddAlias('');
                setAddProxy('');
              } else {
                setAddAlias(buildSuggestedBackupAlias(state.accounts));
                setAddProxy('');
                setShowAddForm(true);
              }
            }}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加备用账号</span>
          </button>
        </div>

        {showAddForm && (
          <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA] p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={addAlias}
                onChange={(e) => setAddAlias(e.target.value)}
                placeholder="账号别名（如：备用号 2）"
                className="h-7 px-2 rounded-lg border border-zinc-200 bg-white text-[11.5px] text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
              />
              <input
                type="text"
                value={addProxy}
                onChange={(e) => setAddProxy(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAddAccount();
                }}
                placeholder="独立代理 URL（可选，如 http://127.0.0.1:7891）"
                className="h-7 px-2 rounded-lg border border-zinc-200 bg-white text-[11.5px] font-mono text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
              />
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-600 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isAddingAccount || !addAlias.trim()}
                onClick={() => void handleAddAccount()}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isAddingAccount && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>创建账号</span>
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          {state.accounts.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              now={now}
              preferredByFamily={state.preferredByFamily}
              healthyAvailableCount={healthyAvailableCount}
              busyKeys={busyKeys}
              onToggleEnabled={handleToggleEnabled}
              onRefreshQuota={handleRefreshAccountQuota}
              onOpenLogin={handleOpenLogin}
              onSetPreferred={handleSetPreferred}
              onClearCooldown={handleClearCooldown}
              onSaveProxy={handleSaveAccountProxy}
              onClearProxy={handleClearAccountProxy}
              onRemoveAccount={handleRemoveAccount}
            />
          ))}
        </div>
      </div>

      {/* 3. 可用模型目录速览区 */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold text-[#18181B]">可用模型目录</h3>
            <span className="px-1.5 py-[1px] rounded-full bg-[#F4F4F5] border border-[#ECECEE] text-[10.5px] font-mono text-zinc-600">
              {state.catalog.models.length}
            </span>
            <span className="text-[10.5px] text-zinc-400">{catalogSourceText}</span>
          </div>
          <span className="text-[10.5px] text-zinc-400">点击「立即使用」直接切入对话</span>
        </div>

        {state.catalog.models.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-200 py-8 text-center text-[12px] text-zinc-400">
            暂无模型目录，点击右上角「刷新模型」获取
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {state.catalog.models.map((model) => (
              <div
                key={model.id}
                className="rounded-xl border border-[#ECECEE] bg-white p-3 flex items-start justify-between gap-2 hover:border-zinc-300 transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className="text-[12.5px] font-medium text-[#18181B] truncate max-w-[150px]"
                      title={model.name}
                    >
                      {model.name}
                    </span>
                    <span className="px-1.5 py-[1px] rounded bg-zinc-100 text-zinc-500 border border-zinc-200 text-[10px] font-mono">
                      {formatContextLabel(model.contextWindow)}
                    </span>
                  </div>
                  <div
                    className="text-[10.5px] text-zinc-400 font-mono truncate"
                    title={model.id}
                  >
                    {model.id}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {model.supportedEfforts.length > 0 ? (
                      model.supportedEfforts.map((effort) => (
                        <span
                          key={effort}
                          className={`px-1.5 py-[1px] rounded text-[10px] border ${
                            effort === model.defaultEffort
                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              : 'bg-[#F8F9FA] text-zinc-500 border-[#ECECEE]'
                          }`}
                        >
                          {effort}
                        </span>
                      ))
                    ) : (
                      <span className="px-1.5 py-[1px] rounded text-[10px] border bg-[#F8F9FA] text-zinc-500 border-[#ECECEE]">
                        独立模型
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleUseModel(model.id)}
                  className="shrink-0 h-7 px-2 rounded-md bg-[#18181B] hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors cursor-pointer"
                  title={`使用 ${model.name} 开启对话`}
                >
                  立即使用
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. 底部可插拔路径信息条：两行布局避免路径与说明相互挤压 */}
      <div className="rounded-xl border border-[#ECECEE] bg-[#FAFAFB] px-3 py-2.5 text-[10.5px] text-zinc-500 space-y-1.5 min-w-0">
        <div className="grid grid-cols-2 gap-2 min-w-0">
          <button
            type="button"
            onClick={() => void openPath(state.pluginPath)}
            className="inline-flex items-center gap-1.5 min-w-0 w-full h-8 px-2.5 rounded-lg border border-[#ECECEE] bg-white hover:border-zinc-300 hover:text-zinc-900 transition-colors cursor-pointer text-left"
            title={`插件目录：${state.pluginPath}`}
          >
            <FolderOpen className="w-3 h-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-zinc-400">插件目录：</span>
              {state.pluginPath}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void openPath(state.dataDir)}
            className="inline-flex items-center gap-1.5 min-w-0 w-full h-8 px-2.5 rounded-lg border border-[#ECECEE] bg-white hover:border-zinc-300 hover:text-zinc-900 transition-colors cursor-pointer text-left"
            title={`数据目录：${state.dataDir}`}
          >
            <FolderOpen className="w-3 h-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-zinc-400">数据目录：</span>
              {state.dataDir}
            </span>
          </button>
        </div>
        <div className="text-[10.5px] text-zinc-400 leading-relaxed">
          删除插件目录即无痕卸载，不影响 Pi Shell 原有功能
        </div>
      </div>

      {/* 可视化 OAuth 登录引导弹窗 */}
      {loginDialog && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/25 backdrop-blur-[2px]"
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <div
            className="w-full max-w-[500px] max-h-[86vh] overflow-y-auto rounded-2xl bg-white border border-[#ECECEE] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.22)] p-5 space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ProviderIcon providerId="antigravity" className="w-6 h-6" />
                <div className="min-w-0">
                  <h3 className="text-[14px] font-semibold text-[#18181B]">Antigravity 官方登录</h3>
                  <div className="text-[11px] text-zinc-400 truncate">
                    账号：{loginDialog.accountAlias}
                    <span className="font-mono ml-1.5">{loginDialog.accountId}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCloseLoginDialog(true)}
                className="p-1 rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                title="取消并关闭"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 实时状态行 */}
            <div
              className={`rounded-lg border px-3 py-2 text-[11.5px] flex items-start gap-2 ${
                loginDialog.status === 'success'
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-700'
                  : loginDialog.status === 'error'
                    ? 'bg-rose-50/80 border-rose-200 text-rose-700'
                    : loginDialog.status === 'cancelled'
                      ? 'bg-zinc-50 border-zinc-200 text-zinc-500'
                      : 'bg-[#F8F9FA] border-[#ECECEE] text-zinc-700'
              }`}
            >
              {loginDialog.status === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : loginDialog.status === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : loginDialog.status === 'starting' ||
                loginDialog.status === 'completing' ? (
                <Loader2 className="w-3.5 h-3.5 shrink-0 mt-0.5 animate-spin" />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0 mt-1.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium">
                  {LOGIN_STATUS_TEXT[loginDialog.status] || loginDialog.status}
                </div>
                {loginDialog.message && (
                  <div className="text-[11px] opacity-80 break-words">{loginDialog.message}</div>
                )}
                {loginDialog.status === 'success' && loginDialog.email && (
                  <div className="text-[11px] font-mono opacity-80">{loginDialog.email}</div>
                )}
              </div>
            </div>

            {/* 授权链接区 */}
            {loginDialog.authUrl ? (
              <div className="space-y-2">
                <div className="text-[11.5px] font-medium text-zinc-700">官方 Google 授权链接</div>
                <div className="rounded-lg border border-zinc-200 bg-[#FAFAFB] px-2.5 py-2 text-[10.5px] font-mono text-zinc-600 break-all max-h-20 overflow-y-auto select-all">
                  {loginDialog.authUrl}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleOpenAuthUrl()}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>在浏览器打开登录</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyAuthUrl()}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] font-medium text-zinc-700 cursor-pointer"
                  >
                    {loginDialog.copied ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{loginDialog.copied ? '已复制' : '复制链接'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center text-[11.5px] text-zinc-400">
                {loginDialog.status === 'starting'
                  ? '正在向 agy 请求 Google 授权链接…'
                  : loginDialog.status === 'error'
                    ? '未获取到授权链接，请查看上方错误信息后重试'
                    : '等待授权链接…'}
              </div>
            )}

            {/* 授权码 / 回调 URL 输入区 */}
            <div className="space-y-2">
              <div className="text-[11.5px] font-medium text-zinc-700">
                粘贴授权码或回调 URL
              </div>
              <input
                type="text"
                value={loginDialog.codeInput}
                disabled={
                  loginDialog.status === 'success' ||
                  loginDialog.status === 'cancelled' ||
                  loginDialog.submitting
                }
                onChange={(e) =>
                  setLoginDialog((prev) =>
                    prev ? { ...prev, codeInput: e.target.value, submitError: undefined } : prev,
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSubmitLoginCode();
                }}
                placeholder="粘贴浏览器授权后得到的授权码或回调 URL"
                className="w-full h-8 px-2.5 rounded-lg border border-zinc-200 bg-white text-[11.5px] font-mono text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 disabled:bg-zinc-50 disabled:text-zinc-400"
              />
              {loginDialog.submitError && (
                <div className="text-[11px] text-rose-600 break-words">{loginDialog.submitError}</div>
              )}
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCloseLoginDialog(true)}
                  className="h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-700 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    loginDialog.submitting ||
                    !loginDialog.codeInput.trim() ||
                    loginDialog.status === 'success' ||
                    loginDialog.status === 'cancelled'
                  }
                  onClick={() => void handleSubmitLoginCode()}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {loginDialog.submitting && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>提交完成登录</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
