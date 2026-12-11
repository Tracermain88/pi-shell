/**
 * ============================================================
 * 【模块说明】极简桌面工作台顶栏（src/components/TopHeader.tsx）
 * 【设计目标】
 *   遵循 Linear / Arc / Claude Desktop 的现代桌面极简美学：
 *   - 固定 48px（h-12）通透顶栏，底边 1px 柔和分割细线（#EAEAE6），留白呼吸感充裕。
 *   - 左侧聚焦当前上下文：侧边栏折叠/展开开关 + 当前会话标题 + 工作区文件夹快捷切换胶囊。
 *   - 右侧严格克制，只保留 3 个最高频、最有质感的核心入口（绝不堆砌冗余按钮）：
 *     1. 「更新 Pi」状态胶囊：后台静默检测一次 npm 最新版，有新版本时亮起柔和呼吸圆点，
 *        点击直达设置中心的「Pi 内核与更新」页；
 *     2. 「分支树」抽屉开关：一键展开/收起右侧原生 .jsonl 会话分支树；
 *     3. 独立的「设置」按钮：精致齿轮图标（尚未配置模型时附带温和提示小圆点），
 *        点击直达设置中心的「模型与账号」小卡片网格页。
 * ============================================================
 */
import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  GitBranch,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ArrowUpCircle,
} from 'lucide-react';
import type { BridgeRuntimeInfo, PiUpdateStatus } from '../types/pi';

export interface TopHeaderProps {
  /** 桥接运行态（含当前工作目录 cwd 与本机检测到的 piVersion） */
  runtime: BridgeRuntimeInfo;
  /** 当前活跃会话显示标题 */
  sessionTitle: string;
  /** 左侧会话导航栏当前是否处于折叠隐藏状态 */
  isSidebarCollapsed: boolean;
  /** 右侧原生分支树抽屉当前是否展开 */
  isTreeOpen: boolean;
  /** 当前是否已有可用模型（为空时在「设置」按钮上展示温和的未配模型小圆点） */
  hasModels: boolean;
  /** 父组件可选传入的更新状态快照（例如在设置弹窗刚更新完内核后同步刷新） */
  updateStatus?: PiUpdateStatus | null;
  /** 切换左侧栏折叠/展开 */
  onToggleSidebar: () => void;
  /** 点击工作区胶囊切换本地项目文件夹 */
  onPickWorkspace: () => void;
  /** 切换右侧原生分支树抽屉 */
  onToggleTree: () => void;
  /** 打开设置中心并精准定位到指定标签页 */
  onOpenSettings: (tab: 'providers' | 'updater' | 'about') => void;
}

/** 将长路径优雅缩写为末尾两级目录名，保持顶栏干净不拥挤 */
function formatWorkspaceChip(fullPath: string): string {
  if (!fullPath) return '选择工作区';
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length === 0) return fullPath;
  if (parts.length === 1) return parts[0];
  return parts.slice(-2).join('/');
}

/** 统一规范化版本号前缀，确保展示为清爽的 v1.9.1 格式（避免出现 vv1.9.1 或缺少 v） */
function normalizeVersionLabel(raw?: string | null): string {
  const cleaned = (raw || '').trim();
  if (!cleaned || cleaned === 'unknown' || cleaned.includes('未检测')) {
    return 'v1.9.1';
  }
  return cleaned.startsWith('v') || cleaned.startsWith('V')
    ? `v${cleaned.slice(1)}`
    : `v${cleaned}`;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  runtime,
  sessionTitle,
  isSidebarCollapsed,
  isTreeOpen,
  hasModels,
  updateStatus: externalUpdateStatus,
  onToggleSidebar,
  onPickWorkspace,
  onToggleTree,
  onOpenSettings,
}) => {
  // 组件内部维护静默检测到的更新信息；若父组件传了最新快照则优先采用父组件快照
  const [silentUpdate, setSilentUpdate] = useState<PiUpdateStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    const api = window.piShell;
    if (!api?.checkPiUpdate) return;

    // 应用启动后在后台静默检查一次 Pi 最新版本，离线或超时均静默容错，绝不打扰用户
    api
      .checkPiUpdate()
      .then((res) => {
        if (!cancelled && res) {
          setSilentUpdate(res);
        }
      })
      .catch(() => {
        // 离线环境下静默忽略
      });

    return () => {
      cancelled = true;
    };
  }, [runtime.piVersion]);

  const effectiveUpdate = externalUpdateStatus ?? silentUpdate;
  const hasNewVersion = Boolean(effectiveUpdate?.hasUpdate);
  const currentVerText = normalizeVersionLabel(
    effectiveUpdate?.currentVersion || runtime.piVersion
  );
  const latestVerText = effectiveUpdate?.latestVersion
    ? normalizeVersionLabel(effectiveUpdate.latestVersion)
    : null;

  return (
    <header className="h-12 shrink-0 px-4 bg-white/95 backdrop-blur-xs border-b border-[#EAEAE6] flex items-center justify-between gap-4 select-none z-20">
      {/* ========== 左侧：侧栏折叠开关 + 当前会话标题 + 工作区文件夹胶囊 ========== */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="p-1.5 rounded-lg text-[#64666A] hover:text-[#18181B] hover:bg-[#F3F3F0] transition-colors cursor-pointer shrink-0"
          title={isSidebarCollapsed ? '展开左侧会话导航栏' : '收起左侧会话导航栏（沉浸宽屏）'}
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>

        <span className="h-3.5 w-px bg-[#EAEAE6] shrink-0" />

        {/* 当前会话标题 */}
        <h2
          className="text-[13px] font-medium text-[#18181B] truncate max-w-[240px] sm:max-w-[320px]"
          title={sessionTitle}
        >
          {sessionTitle || '新对话'}
        </h2>

        {/* 当前工作区快捷切换胶囊 */}
        <button
          type="button"
          onClick={onPickWorkspace}
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F7F7F5] hover:bg-[#EFEFED] border border-[#EAEAE6] hover:border-[#DCDCD6] text-[11.5px] text-[#57585A] hover:text-[#18181B] transition-all cursor-pointer shrink-0 max-w-[210px]"
          title={`当前工作区：${runtime.cwd}\n点击切换项目文件夹`}
        >
          <FolderOpen className="w-3.5 h-3.5 text-[#787774] shrink-0" />
          <span className="truncate font-mono text-[11px]">
            {formatWorkspaceChip(runtime.cwd)}
          </span>
        </button>
      </div>

      {/* ========== 右侧：严格只放 3 个高质感核心操作入口 ========== */}
      <div className="flex items-center gap-2 shrink-0">
        {/* 1. 「更新 Pi」状态胶囊按钮 -> 直达 SettingsModal 的 updater 页 */}
        <button
          type="button"
          onClick={() => onOpenSettings('updater')}
          className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11.5px] font-medium transition-all cursor-pointer ${
            hasNewVersion
              ? 'bg-amber-50/90 hover:bg-amber-100/80 border-amber-200/90 text-amber-900 shadow-2xs'
              : 'bg-[#F8F8F6] hover:bg-[#EFEFED] border-[#E6E6E2] text-[#57585A] hover:text-[#18181B]'
          }`}
          title={
            hasNewVersion
              ? `检测到新版本 ${latestVerText || ''}，点击打开一键更新面板`
              : `当前内核 ${currentVerText}，点击检查或同步最新 Pi 内核与扩展`
          }
        >
          {hasNewVersion ? (
            <>
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500" />
              </span>
              <span>
                {latestVerText ? `有新版本 ${latestVerText}` : '发现 Pi 新版本'}
              </span>
            </>
          ) : (
            <>
              <ArrowUpCircle className="w-3.5 h-3.5 text-[#787774]" />
              <span>Pi {currentVerText} · 更新</span>
            </>
          )}
        </button>

        {/* 2. 「分支树」抽屉开关按钮 */}
        <button
          type="button"
          onClick={onToggleTree}
          className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs font-medium transition-all cursor-pointer ${
            isTreeOpen
              ? 'bg-[#18181B] border-[#18181B] text-white shadow-2xs'
              : 'bg-white hover:bg-[#F6F6F4] border-[#E6E6E2] text-[#3F3F46] hover:text-[#18181B]'
          }`}
          title="展开或收起右侧原生 .jsonl 会话分支树"
        >
          <GitBranch className="w-3.5 h-3.5" />
          <span>分支树</span>
        </button>

        {/* 3. 独立的「设置」按钮 -> 直达 SettingsModal 的 providers（模型与账号小卡片）页 */}
        <button
          type="button"
          onClick={() => onOpenSettings('providers')}
          className="relative inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white hover:bg-[#F6F6F4] border border-[#E6E6E2] hover:border-[#D4D4CE] text-xs font-medium text-[#18181B] shadow-2xs transition-all cursor-pointer"
          title={
            hasModels
              ? '打开设置中心：管理模型订阅账号、API Key 与本地模型'
              : '尚未配置可用模型，点击打开模型与账号小卡片中心'
          }
        >
          <Settings className="w-3.5 h-3.5 text-[#52525B]" />
          <span>设置</span>
          {!hasModels && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-amber-500 ring-2 ring-amber-500/20"
              aria-label="尚未配置模型提示"
            />
          )}
        </button>
      </div>
    </header>
  );
};
