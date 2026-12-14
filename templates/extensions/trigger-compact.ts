/**
 * ============================================================
 * 【模块说明】Pi Shell 自适应上下文自动压缩扩展（extensions/trigger-compact.ts）
 * 【对标能力】官方 examples/extensions/trigger-compact.ts 增强版
 * 【核心机制（100% 官方 ExtensionAPI，零 System Prompt Token 占用）】
 *   1. 动态读取当前模型上游真实上下文窗口（usage.contextWindow || ctx.model.contextWindow），
 *      绝不硬编码任何模型名称或固定 100K/128K 阈值；
 *   2. 单调分段自适应阈值公式 computeThreshold(cw, cfg)，随 128K → 256K → 1M → 2M+ 窗口自然平滑伸缩，
 *      且严格遵守 maxSafe = Math.max(16_384, cw - 24_576) 安全保留区；
 *   3. 防重入与防死循环保护：维护 isCompacting 并发锁、lastFailedAt 90 秒失败冷却、
 *      以及按会话/分支/模型跟踪的跨阈值平滑触发状态；
 *   4. 提供 /autocompact 实时查看透明状态或原子落盘策略（auto | off | <N>% | <N>k | <N>），
 *      同时保留 /trigger-compact [重点保留说明] 手动即时压缩。
 * ============================================================
 */
import fs from "fs";
import os from "os";
import path from "path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export type AutocompactMode = "auto" | "percent" | "tokens" | "off";

export interface AutocompactConfig {
  mode: AutocompactMode;
  value?: number;
}

const AUTOCOMPACT_FILENAME = "pi-shell-autocompact.json";
const MIN_SAFE_THRESHOLD = 16_384;
const RESERVE_BUFFER_TOKENS = 24_576;
const FAILURE_COOLDOWN_MS = 90_000;
const COMPACT_LOCK_TIMEOUT_MS = 180_000;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

/** 解析生效的 Pi Agent 数据目录（优先 PI_CODING_AGENT_DIR，其次已存在的 D 盘目录或 ~/.pi/agent） */
export function resolveAgentDir(): string {
  const fromEnv = (process.env.PI_CODING_AGENT_DIR || "").trim();
  if (fromEnv) return fromEnv;
  if (fs.existsSync("D:\\aiwork\\piwork\\pi-agent")) {
    return "D:\\aiwork\\piwork\\pi-agent";
  }
  return path.join(os.homedir(), ".pi", "agent");
}

export function getAutocompactConfigPath(): string {
  return path.join(resolveAgentDir(), AUTOCOMPACT_FILENAME);
}

/** 读取自动压缩配置（文件不存在或字段异常时安全回退 { mode: 'auto' }） */
export function loadAutocompactConfig(): AutocompactConfig {
  const cfgPath = getAutocompactConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return { mode: "auto" };
  }
  try {
    const raw = fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return { mode: "auto" };
    const parsed = JSON.parse(raw) as Partial<AutocompactConfig>;
    if (parsed.mode === "off" || parsed.mode === "auto") {
      return { mode: parsed.mode };
    }
    if (parsed.mode === "percent") {
      const val =
        typeof parsed.value === "number" && Number.isFinite(parsed.value)
          ? clamp(Math.round(parsed.value * 10) / 10, 20, 95)
          : 75;
      return { mode: "percent", value: val };
    }
    if (parsed.mode === "tokens") {
      const val =
        typeof parsed.value === "number" && Number.isFinite(parsed.value)
          ? Math.max(MIN_SAFE_THRESHOLD, Math.round(parsed.value))
          : 100_000;
      return { mode: "tokens", value: val };
    }
  } catch {
    // 忽略损坏配置，降级默认自适应模式
  }
  return { mode: "auto" };
}

/** 原子写入自动压缩配置文件 */
export function saveAutocompactConfig(cfg: AutocompactConfig): AutocompactConfig {
  let normalized: AutocompactConfig;
  if (cfg.mode === "off" || cfg.mode === "auto") {
    normalized = { mode: cfg.mode };
  } else if (cfg.mode === "percent") {
    const val =
      typeof cfg.value === "number" && Number.isFinite(cfg.value)
        ? clamp(Math.round(cfg.value * 10) / 10, 20, 95)
        : 75;
    normalized = { mode: "percent", value: val };
  } else {
    const val =
      typeof cfg.value === "number" && Number.isFinite(cfg.value)
        ? Math.max(MIN_SAFE_THRESHOLD, Math.round(cfg.value))
        : 100_000;
    normalized = { mode: "tokens", value: val };
  }

  const cfgPath = getAutocompactConfigPath();
  const dir = path.dirname(cfgPath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(normalized, null, 2) + "\n";
  const tmpPath = `${cfgPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    fs.renameSync(tmpPath, cfgPath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // 忽略临时文件清理异常
    }
    fs.writeFileSync(cfgPath, payload, "utf8");
  }
  return normalized;
}

/**
 * 单调自适应阈值计算公式：
 * - maxSafe = Math.max(16_384, cw - 24_576)（绝不超过 Pi 自身安全保留区）
 * - off -> null
 * - percent -> clamp(Math.round(cw * clamp(value, 20, 95) / 100), 16_384, maxSafe)
 * - tokens -> clamp(value, 16_384, maxSafe)
 * - auto -> 分段连续单调公式，最终 clamp 到 [16_384, maxSafe]
 */
export function computeThreshold(cw: number, cfg: AutocompactConfig): number | null {
  if (!Number.isFinite(cw) || cw <= 0) {
    return null;
  }
  if (cfg.mode === "off") {
    return null;
  }

  const maxSafe = Math.max(MIN_SAFE_THRESHOLD, Math.floor(cw) - RESERVE_BUFFER_TOKENS);

  if (cfg.mode === "percent") {
    const rawPct =
      typeof cfg.value === "number" && Number.isFinite(cfg.value) ? cfg.value : 75;
    const pct = clamp(rawPct, 20, 95);
    const target = Math.round((cw * pct) / 100);
    return clamp(target, MIN_SAFE_THRESHOLD, maxSafe);
  }

  if (cfg.mode === "tokens") {
    const rawTokens =
      typeof cfg.value === "number" && Number.isFinite(cfg.value)
        ? Math.round(cfg.value)
        : 100_000;
    return clamp(rawTokens, MIN_SAFE_THRESHOLD, maxSafe);
  }

  // mode === 'auto'：单调分段自适应（随未来 2M/10M 窗口自然伸缩）
  let autoTarget: number;
  if (cw <= 262_144) {
    autoTarget = Math.round(cw * 0.75);
  } else if (cw <= 600_000) {
    autoTarget = Math.min(Math.round(cw * 0.75), 360_000);
  } else {
    autoTarget = Math.max(360_000, Math.round(cw * 0.4));
  }

  return clamp(autoTarget, MIN_SAFE_THRESHOLD, maxSafe);
}

/** 解析 /autocompact 命令参数 */
export function parseAutocompactArg(
  rawArg: string
): { ok: true; config: AutocompactConfig } | { ok: false; error: string } {
  const arg = rawArg.trim().toLowerCase().replace(/_/g, "");
  if (arg === "auto") {
    return { ok: true, config: { mode: "auto" } };
  }
  if (arg === "off") {
    return { ok: true, config: { mode: "off" } };
  }

  // 百分比模式：如 75% / 80.5%
  const pctMatch = arg.match(/^([+-]?\d+(?:\.\d+)?)\s*%$/);
  if (pctMatch) {
    const num = Number(pctMatch[1]);
    if (!Number.isFinite(num) || num < 20 || num > 95) {
      return {
        ok: false,
        error: "百分比阈值需在 20% ~ 95% 之间（例如：/autocompact 75%）",
      };
    }
    return {
      ok: true,
      config: { mode: "percent", value: Math.round(num * 10) / 10 },
    };
  }

  // 固定 Token 模式：如 500k / 1.2m / 600000
  const tokenMatch = arg.match(/^([+-]?\d+(?:\.\d+)?)\s*([km])?$/);
  if (tokenMatch) {
    const base = Number(tokenMatch[1]);
    const unit = tokenMatch[2];
    const multiplier = unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1;
    const tokens = Math.round(base * multiplier);
    if (!Number.isFinite(tokens) || tokens < MIN_SAFE_THRESHOLD) {
      return {
        ok: false,
        error: `固定 Token 阈值不能低于 ${MIN_SAFE_THRESHOLD.toLocaleString("en-US")}（例如：/autocompact 200k 或 /autocompact 500000）`,
      };
    }
    return {
      ok: true,
      config: { mode: "tokens", value: tokens },
    };
  }

  return {
    ok: false,
    error: "无效参数。用法：/autocompact [auto | off | <20~95>% | <数字>k | <数字>]",
  };
}

/** 格式化 Token 数量为清爽可读文本（如 400,000 / 400K，1,000,000 / 1M） */
export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const exact = Math.round(tokens).toLocaleString("en-US");
  if (tokens >= 1_000_000) {
    const m = (tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 2).replace(/\.?0+$/, "");
    return `${exact} (${m}M)`;
  }
  if (tokens >= 1_000) {
    const k = Math.round(tokens / 1_000);
    return `${exact} (~${k}K)`;
  }
  return exact;
}

function describeStrategy(cfg: AutocompactConfig): string {
  switch (cfg.mode) {
    case "auto":
      return "智能自适应 (auto)";
    case "off":
      return "已关闭 (off)";
    case "percent":
      return `按比例 (${cfg.value ?? 75}%)`;
    case "tokens":
      return `固定 Token (${formatTokenCount(cfg.value ?? 100_000)})`;
  }
}

function readContextWindow(ctx: ExtensionContext): {
  cw: number;
  currentTokens: number | null;
  percent: number | null;
} {
  const usage = ctx.getContextUsage();
  const cw = usage?.contextWindow || ctx.model?.contextWindow || 0;
  const currentTokens = typeof usage?.tokens === "number" ? usage.tokens : null;
  const percent =
    typeof usage?.percent === "number"
      ? usage.percent
      : currentTokens !== null && cw > 0
        ? (currentTokens / cw) * 100
        : null;
  return { cw, currentTokens, percent };
}

function buildTrackKey(ctx: ExtensionContext): { trackKey: string; epochKey: string } {
  let sessionId = "session";
  let latestCompactionId = "root";
  let branchAnchor = "root";
  try {
    sessionId = ctx.sessionManager.getSessionId?.() || "session";
    const branch = ctx.sessionManager.getBranch?.() || [];
    if (branch.length > 0) {
      branchAnchor = branch[0]?.id || "root";
      for (let i = branch.length - 1; i >= 0; i--) {
        if (branch[i]?.type === "compaction") {
          latestCompactionId = branch[i].id;
          break;
        }
      }
    }
  } catch {
    // 忽略只读或模拟上下文下的分支读取异常
  }
  const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown-model";
  const trackKey = `${sessionId}::${branchAnchor}::${modelKey}`;
  const epochKey = `${trackKey}::${latestCompactionId}`;
  return { trackKey, epochKey };
}

export default function (pi: ExtensionAPI) {
  // 子代理内部不重复执行自动压缩与通知
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  let isCompacting = false;
  let compactStartedAt = 0;
  let lastFailedAt = 0;
  let justCompacted = false;

  // 按会话/分支/模型跟踪上一轮 Token 水位与已触发压缩纪元
  const lastTokensByTrack = new Map<string, number>();
  const triggeredEpochs = new Set<string>();

  const resetTrackingState = () => {
    lastTokensByTrack.clear();
    triggeredEpochs.clear();
    justCompacted = false;
  };

  const isCompactLocked = (): boolean => {
    if (!isCompacting) return false;
    if (Date.now() - compactStartedAt > COMPACT_LOCK_TIMEOUT_MS) {
      isCompacting = false;
      return false;
    }
    return true;
  };

  const triggerCompaction = (
    ctx: ExtensionContext,
    options: {
      customInstructions?: string;
      source: "auto" | "manual";
      cw: number;
      threshold: number | null;
      currentTokens: number | null;
      triggerSignature?: string;
    }
  ) => {
    if (isCompactLocked()) {
      if (options.source === "manual" && ctx.hasUI) {
        ctx.ui.notify("上下文压缩正在进行中，请稍候…", "info");
      }
      return;
    }

    isCompacting = true;
    compactStartedAt = Date.now();

    if (ctx.hasUI) {
      if (options.source === "auto" && options.cw > 0 && options.threshold !== null) {
        const usedLabel =
          options.currentTokens !== null ? `当前已用 ${formatTokenCount(options.currentTokens)}，` : "";
        ctx.ui.notify(
          `已达自适应压缩水位（${usedLabel}阈值 ${formatTokenCount(options.threshold)} / 模型窗口 ${formatTokenCount(options.cw)}），正在自动精简上下文…`,
          "info"
        );
      } else {
        const cwHint = options.cw > 0 ? `（当前模型窗口 ${formatTokenCount(options.cw)}）` : "";
        ctx.ui.notify(`正在执行上下文压缩${cwHint}…`, "info");
      }
    }

    try {
      ctx.compact({
        customInstructions: options.customInstructions,
        onComplete: () => {
          isCompacting = false;
          justCompacted = true;
          if (ctx.hasUI) {
            ctx.ui.notify("上下文压缩已完成，后续对话将轻装继续。", "info");
          }
        },
        onError: (error) => {
          isCompacting = false;
          lastFailedAt = Date.now();
          if (options.triggerSignature) {
            triggeredEpochs.delete(options.triggerSignature);
          }
          if (ctx.hasUI) {
            ctx.ui.notify(
              `上下文压缩失败（90 秒内暂停自动重试）：${error?.message || String(error)}`,
              "error"
            );
          }
        },
      });
    } catch (err) {
      isCompacting = false;
      lastFailedAt = Date.now();
      if (options.triggerSignature) {
        triggeredEpochs.delete(options.triggerSignature);
      }
      if (ctx.hasUI) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.ui.notify(`上下文压缩调用异常：${msg}`, "error");
      }
    }
  };

  pi.on("session_start", () => {
    isCompacting = false;
    compactStartedAt = 0;
    resetTrackingState();
  });

  pi.on("session_tree", () => {
    justCompacted = false;
  });

  pi.on("turn_end", (_event, ctx) => {
    if (isCompactLocked()) {
      return;
    }

    const { cw, currentTokens } = readContextWindow(ctx);
    if (currentTokens === null || cw <= 0) {
      return;
    }

    const cfg = loadAutocompactConfig();
    const threshold = computeThreshold(cw, cfg);
    const { trackKey, epochKey } = buildTrackKey(ctx);
    lastTokensByTrack.set(trackKey, currentTokens);

    if (threshold === null) {
      return;
    }

    const triggerSignature = `${epochKey}::${threshold}`;

    if (currentTokens < threshold) {
      justCompacted = false;
      triggeredEpochs.delete(triggerSignature);
      const epochPrefix = `${epochKey}::`;
      for (const sig of Array.from(triggeredEpochs)) {
        if (sig.startsWith(epochPrefix)) {
          const recordedThreshold = Number(sig.slice(epochPrefix.length));
          if (Number.isFinite(recordedThreshold) && currentTokens < recordedThreshold) {
            triggeredEpochs.delete(sig);
          }
        }
      }
      return;
    }

    // 刚完成压缩后的紧邻首轮若仍高于阈值（极端超大单轮消息），避免连续每轮死循环重压
    if (justCompacted) {
      justCompacted = false;
      triggeredEpochs.add(triggerSignature);
      return;
    }

    // 压缩失败后 90 秒冷却期内不重复自动触发
    if (lastFailedAt > 0 && Date.now() - lastFailedAt < FAILURE_COOLDOWN_MS) {
      return;
    }

    // 只要当前纪元+阈值组合尚未成功触发过（含正常跨线、冷启动大对话、或用户在设置面板动态调低阈值），即平滑触发一次
    if (triggeredEpochs.has(triggerSignature)) {
      return;
    }

    triggeredEpochs.add(triggerSignature);
    triggerCompaction(ctx, {
      source: "auto",
      cw,
      threshold,
      currentTokens,
      triggerSignature,
    });
  });

  // 1. 注册 /autocompact：查看透明状态与实时调节自动压缩策略
  pi.registerCommand("autocompact", {
    description: "查看或配置自适应上下文自动压缩策略（用法：/autocompact [auto | off | 75% | 500k | 600000]）",
    handler: async (args, ctx) => {
      const trimmed = (args || "").trim();
      if (!trimmed) {
        const cfg = loadAutocompactConfig();
        const { cw, currentTokens, percent } = readContextWindow(ctx);
        const threshold = computeThreshold(cw, cfg);
        const modelLabel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "未选择模型";
        const cwLabel = cw > 0 ? `${formatTokenCount(cw)} tokens` : "待识别";
        const usageLabel =
          currentTokens !== null
            ? `${formatTokenCount(currentTokens)} tokens${percent !== null ? ` (${percent.toFixed(1)}%)` : ""}`
            : "暂无统计（等待响应或刚完成压缩）";
        const thresholdLabel =
          cfg.mode === "off"
            ? "已关闭自动触发"
            : threshold !== null && cw > 0
              ? `${formatTokenCount(threshold)} tokens (${((threshold / cw) * 100).toFixed(1)}%)`
              : "待识别模型窗口后动态计算";

        ctx.ui.notify(
          `自动压缩状态 · 模型：${modelLabel} ｜ 上游窗口：${cwLabel} ｜ 当前已用：${usageLabel} ｜ 策略：${describeStrategy(cfg)} ｜ 触发阈值：${thresholdLabel}`,
          "info"
        );
        return;
      }

      const parsed = parseAutocompactArg(trimmed);
      if (!parsed.ok) {
        ctx.ui.notify(parsed.error, "warning");
        return;
      }

      const saved = saveAutocompactConfig(parsed.config);
      // 配置更新后清空旧阈值跨线记忆，让新阈值在下一轮平滑生效
      resetTrackingState();
      lastFailedAt = 0;

      const { cw } = readContextWindow(ctx);
      const nextThreshold = computeThreshold(cw, saved);
      const thresholdHint =
        saved.mode === "off"
          ? "已关闭自动上下文压缩（仍可随时用 /trigger-compact 手动压缩）"
          : cw > 0 && nextThreshold !== null
            ? `当前模型窗口 ${formatTokenCount(cw)} 下将在 ${formatTokenCount(nextThreshold)} tokens 时自动触发`
            : "将在识别模型窗口后按新策略动态生效";

      ctx.ui.notify(
        `已更新自动压缩策略为「${describeStrategy(saved)}」：${thresholdHint}`,
        "info"
      );
    },
  });

  // 2. 保留 /trigger-compact [重点保留说明]：随时手动触发压缩
  pi.registerCommand("trigger-compact", {
    description: "立即手动触发上下文压缩（可选附带重点保留说明：/trigger-compact [保留说明]）",
    handler: async (args, ctx) => {
      const instructions = (args || "").trim() || undefined;
      const { cw, currentTokens } = readContextWindow(ctx);
      const threshold = computeThreshold(cw, loadAutocompactConfig());
      triggerCompaction(ctx, {
        customInstructions: instructions,
        source: "manual",
        cw,
        threshold,
        currentTokens,
      });
    },
  });
}
