/**
 * ============================================================
 * 【模块说明】Pi Shell 敏感路径防误写保护扩展（extensions/protected-paths.ts）
 * 【对标能力】官方 examples/extensions/protected-paths.ts（Windows + Pi Shell 全面加固版）
 * 【核心机制（100% 官方 ExtensionAPI，零 System Prompt Token 占用）】
 *   1. 实时读取 `<agent-dir>/pi-shell-protected-paths.json`
 *      （默认保护：`.env`、`.env.*`、`.git/`、`node_modules/`、`auth.json`、`mcp-auth.json`）；
 *   2. 监听官方 `tool_call` 事件拦截 `write` 与 `edit`：
 *      - 按 Pi 路径规则剥离前导 `@`、`file://`、`~` 及 Git Bash `/d/...` 盘符，解析真实物理路径防软链越界，
 *        统一 `/` 分隔符并小写比较；
 *      - 严格按文件名、完整路径段、通配符或绝对目录前缀精准匹配（例如 `.env` 命中 `.env` 与 `foo/.env`，
 *        绝不误伤 `my-env-note.md`；支持 `D:/docs/originals/` 锁定整套底稿目录不可改）；
 *   3. 提供 `/protect` 命令：无参查看状态与清单，支持 `/protect add <规则>`、`/protect remove <规则>`、
 *      `/protect on|off` 实时管理并原子落盘。
 * ============================================================
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface ProtectedPathsConfig {
  enabled: boolean;
  paths: string[];
}

export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  ".env",
  ".env.*",
  ".git/",
  "node_modules/",
  "auth.json",
  "mcp-auth.json",
];

const PROTECTED_PATHS_FILENAME = "pi-shell-protected-paths.json";
const UNICODE_SPACES_RE = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** 解析生效的 Pi Agent 数据目录（优先 PI_CODING_AGENT_DIR，其次已存在的 D 盘目录或 ~/.pi/agent） */
export function resolveAgentDir(): string {
  const fromEnv = (process.env.PI_CODING_AGENT_DIR || "").trim();
  if (fromEnv) return fromEnv;
  if (fs.existsSync("D:\\aiwork\\piwork\\pi-agent")) {
    return "D:\\aiwork\\piwork\\pi-agent";
  }
  return path.join(os.homedir(), ".pi", "agent");
}

export function getProtectedPathsConfigPath(): string {
  return path.join(resolveAgentDir(), PROTECTED_PATHS_FILENAME);
}

/** 读取敏感路径保护配置 */
export function loadProtectedPathsConfig(): ProtectedPathsConfig {
  const cfgPath = getProtectedPathsConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return { enabled: true, paths: [...DEFAULT_PROTECTED_PATHS] };
  }
  try {
    const raw = fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) {
      return { enabled: true, paths: [...DEFAULT_PROTECTED_PATHS] };
    }
    const parsed = JSON.parse(raw) as Partial<ProtectedPathsConfig>;
    const enabled = typeof parsed.enabled === "boolean" ? parsed.enabled : true;
    const paths = Array.isArray(parsed.paths)
      ? parsed.paths.map((item) => String(item ?? "").trim()).filter(Boolean)
      : [...DEFAULT_PROTECTED_PATHS];
    return { enabled, paths };
  } catch {
    return { enabled: true, paths: [...DEFAULT_PROTECTED_PATHS] };
  }
}

/** 原子落盘敏感路径保护配置 */
export function saveProtectedPathsConfig(cfg: ProtectedPathsConfig): ProtectedPathsConfig {
  const seen = new Set<string>();
  const dedupedPaths: string[] = [];
  for (const raw of cfg.paths) {
    const item = String(raw ?? "").trim();
    if (!item) continue;
    const key = canonicalRuleKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    dedupedPaths.push(item);
  }

  const normalized: ProtectedPathsConfig = {
    enabled: Boolean(cfg.enabled),
    paths: dedupedPaths,
  };

  const cfgPath = getProtectedPathsConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const payload = JSON.stringify(normalized, null, 2) + "\n";
  const tmpPath = `${cfgPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    fs.renameSync(tmpPath, cfgPath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // 忽略清理异常
    }
    fs.writeFileSync(cfgPath, payload, "utf8");
  }
  return normalized;
}

/**
 * 清理 Windows 设备命名空间前缀（\\?\、\\.\、//?/、//./ 及 UNC 变体），
 * 并剥离盘符冒号（索引 1）之后任意路径段上的 NTFS 备用数据流后缀（:stream:$DATA）与段尾句点/空格。
 */
function sanitizeWinSpecialPathSyntax(input: string): string {
  let s = input;
  if (/^(?:\\\\|\/\/)[?.](?:\\|\/)UNC(?:\\|\/)/i.test(s)) {
    s = "//" + s.replace(/^(?:\\\\|\/\/)[?.](?:\\|\/)UNC(?:\\|\/)/i, "");
  } else if (/^(?:\\\\|\/\/)[?.](?:\\|\/)/.test(s)) {
    s = s.replace(/^(?:\\\\|\/\/)[?.](?:\\|\/)/, "");
  }

  let driveNoSlashPrefix = "";
  const driveNoSlashMatch = s.match(/^([a-z]:)(?![\\/])(.*)$/i);
  if (driveNoSlashMatch) {
    driveNoSlashPrefix = driveNoSlashMatch[1];
    s = driveNoSlashMatch[2];
  }

  const normSlashes = s.replace(/\\/g, "/");
  const leadingMatch = normSlashes.match(/^\/+/);
  const leadingSlashes = leadingMatch ? (leadingMatch[0].length >= 2 ? "//" : "/") : "";
  const trailingSlash =
    normSlashes.length > leadingSlashes.length && normSlashes.endsWith("/") ? "/" : "";

  const body = normSlashes.slice(leadingSlashes.length).replace(/\/+$/, "");
  if (!body) {
    return driveNoSlashPrefix + leadingSlashes;
  }

  const rawSegments = body.split("/");
  const cleanSegments: string[] = [];

  for (let i = 0; i < rawSegments.length; i++) {
    let seg = rawSegments[i];
    if (!seg) continue;

    // 保留第 0 段标准盘符（如 D:）的索引 1 冒号
    if (i === 0 && !leadingSlashes && !driveNoSlashPrefix && /^[a-z]:$/i.test(seg)) {
      cleanSegments.push(seg);
      continue;
    }

    // 保留相对导航段 . 与 ..
    if (seg === "." || seg === "..") {
      cleanSegments.push(seg);
      continue;
    }

    // 剥离 NTFS ADS 数据流后缀（如 auth.json::$DATA、file.txt:zone.identifier）
    const colonIdx = seg.indexOf(":");
    if (colonIdx !== -1) {
      seg = seg.slice(0, colonIdx);
    }

    // 剥离 Windows 文件系统忽略的段尾句点与空格（如 "auth.json. " -> "auth.json"）
    const stripped = seg.replace(/[. ]+$/, "");
    if (stripped) {
      seg = stripped;
    }

    if (seg) {
      cleanSegments.push(seg);
    }
  }

  return `${driveNoSlashPrefix}${leadingSlashes}${cleanSegments.join("/")}${trailingSlash}`;
}

/** 对齐 Pi 内核路径清洗（处理前导 @、file://、~ 主目录、Git Bash /d/... 盘符、Win32 设备前缀及 NTFS ADS 流后缀） */
export function cleanPiInputPath(rawInput: string): string {
  let cleaned = String(rawInput || "").replace(UNICODE_SPACES_RE, " ").trim();
  if (!cleaned) return "";
  if (cleaned.startsWith("@")) {
    cleaned = cleaned.slice(1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try {
      cleaned = fileURLToPath(cleaned);
    } catch {
      // 非标准 file URL（例如跨平台规则写法 file:///D:/docs/）优雅回退剥离
      cleaned = cleaned.replace(/^file:\/\/\/?(?=[a-z]:)/i, "").replace(/^file:\/\//i, "");
    }
  }

  // 先剥离一次前导 Win32 设备前缀，便于后续识别盘符或主目录
  if (/^(?:\\\\|\/\/)[?.](?:\\|\/)UNC(?:\\|\/)/i.test(cleaned)) {
    cleaned = "//" + cleaned.replace(/^(?:\\\\|\/\/)[?.](?:\\|\/)UNC(?:\\|\/)/i, "");
  } else if (/^(?:\\\\|\/\/)[?.](?:\\|\/)/.test(cleaned)) {
    cleaned = cleaned.replace(/^(?:\\\\|\/\/)[?.](?:\\|\/)/, "");
  }

  // 转换 Git Bash 盘符前缀（如 /d/docs/originals 或 /mnt/d/... 或 /cygdrive/d/...）
  const gitBashDrive = cleaned.match(/^\/(?:(?:mnt|cygdrive)\/)?([a-z])(?:\/(.*))?$/i);
  if (gitBashDrive && (process.platform === "win32" || !fs.existsSync(`/${gitBashDrive[1]}`))) {
    const rest = gitBashDrive[2] || "";
    cleaned = `${gitBashDrive[1].toUpperCase()}:/${rest}`;
  }

  const home = os.homedir();
  if (cleaned === "~") {
    return home;
  }
  if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    cleaned = path.join(home, cleaned.slice(2));
  }

  return sanitizeWinSpecialPathSyntax(cleaned);
}

/** 解析路径（或其最近已存在祖先目录）的真实物理路径，阻断软链/Junction 绕过受保护目录 */
function resolveRealPathWithMissingTail(absPath: string): string {
  const resolved = path.resolve(absPath);
  const tailSegments: string[] = [];
  let current = resolved;

  while (true) {
    try {
      if (fs.existsSync(current)) {
        const realExisting = fs.realpathSync(current);
        return tailSegments.length > 0
          ? path.join(realExisting, ...tailSegments.reverse())
          : realExisting;
      }
    } catch {
      // 继续向上回溯父目录
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    tailSegments.push(path.basename(current));
    current = parent;
  }
}

/** 转为统一正斜杠且小写（保留是否为目录末尾斜杠语义由调用方控制） */
function toLowerPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
}

function stripTrailingSlashes(p: string): string {
  if (/^[a-z]:\/$/i.test(p) || p === "/") return p;
  return p.replace(/\/+$/, "");
}

function canonicalRuleKey(rawRule: string): string {
  const cleaned = cleanPiInputPath(rawRule);
  return toLowerPosix(cleaned || rawRule.trim());
}

/** 将通配符模式转为正则（** 匹配跨目录任意字符，* 与 ? 不跨越 /） */
function globToRegExp(globPattern: string): RegExp {
  let regexStr = "^";
  let i = 0;
  while (i < globPattern.length) {
    const ch = globPattern[i];
    if (ch === "*") {
      if (globPattern[i + 1] === "*") {
        if (globPattern[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 3;
          continue;
        }
        regexStr += ".*";
        i += 2;
        continue;
      }
      regexStr += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
      continue;
    }
    if ("\\^$+?.()|{}[]".includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
    i += 1;
  }
  regexStr += "$";
  return new RegExp(regexStr, "i");
}

function hasWildcard(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
}

function isAbsoluteRulePosix(rulePosix: string): boolean {
  return /^[a-z]:(?:\/|$)/i.test(rulePosix) || rulePosix.startsWith("/");
}

/** 判断候选正斜杠路径中是否包含完整连续的相对路径段 subPath（严格以 / 或首尾为边界） */
function containsExactSubPath(candidatePosix: string, subPath: string): boolean {
  if (!candidatePosix || !subPath) return false;
  if (candidatePosix === subPath) return true;
  if (candidatePosix.startsWith(`${subPath}/`)) return true;
  if (candidatePosix.endsWith(`/${subPath}`)) return true;
  return candidatePosix.includes(`/${subPath}/`);
}

/**
 * 检查目标路径是否命中任一敏感保护规则；若命中则返回命中的原始规则字符串，否则返回 null。
 */
export function matchProtectedPath(
  rawTargetPath: string,
  cwd: string,
  rules: readonly string[]
): string | null {
  const cleanedTarget = cleanPiInputPath(rawTargetPath);
  if (!cleanedTarget) return null;

  const cleanedCwd = cleanPiInputPath(cwd || process.cwd()) || process.cwd();
  const absCwd = path.resolve(cleanedCwd);

  // 针对跨平台绝对路径输入（如在 Windows/POSIX 测试中传入 D:/docs/...）统一识别绝对性
  const targetLooksWinAbs = /^[a-z]:[\\/]/i.test(cleanedTarget);
  const absTarget =
    path.isAbsolute(cleanedTarget) || targetLooksWinAbs
      ? targetLooksWinAbs && process.platform !== "win32"
        ? cleanedTarget
        : path.resolve(cleanedTarget)
      : path.resolve(absCwd, cleanedTarget);

  const realTarget =
    targetLooksWinAbs && process.platform !== "win32"
      ? absTarget
      : resolveRealPathWithMissingTail(absTarget);
  const realCwd = resolveRealPathWithMissingTail(absCwd);

  const absTargetPosix = stripTrailingSlashes(toLowerPosix(absTarget));
  const realTargetPosix = stripTrailingSlashes(toLowerPosix(realTarget));
  const absCwdPosix = stripTrailingSlashes(toLowerPosix(absCwd));
  const realCwdPosix = stripTrailingSlashes(toLowerPosix(realCwd));

  const candidateAbsList = Array.from(new Set([absTargetPosix, realTargetPosix]));

  // 计算相对于 cwd 的干净相对路径（若目标位于 cwd 内）
  const candidateRelList: string[] = [];
  for (const [base, full] of [
    [absCwdPosix, absTargetPosix],
    [realCwdPosix, realTargetPosix],
  ] as const) {
    const prefix = base.endsWith("/") ? base : `${base}/`;
    if (full.startsWith(prefix)) {
      const rel = full.slice(prefix.length);
      if (rel && !candidateRelList.includes(rel)) {
        candidateRelList.push(rel);
      }
    }
  }

  // 同时将输入路径本身经 posix.normalize 消解 ./ 与 ../ 后的形态加入相对候选（仅当其不越出根）
  if (!isAbsoluteRulePosix(toLowerPosix(cleanedTarget))) {
    const normInput = stripTrailingSlashes(
      path.posix.normalize(toLowerPosix(cleanedTarget)).replace(/^\.\//, "")
    );
    if (normInput && normInput !== "." && !normInput.startsWith("../") && normInput !== "..") {
      if (!candidateRelList.includes(normInput)) {
        candidateRelList.push(normInput);
      }
    }
  }

  const allCandidates = Array.from(new Set([...candidateRelList, ...candidateAbsList]));

  for (const originalRule of rules) {
    const rawTrimmed = String(originalRule || "").trim();
    if (!rawTrimmed) continue;

    const hadTrailingSlash = /[\\/]$/.test(rawTrimmed);
    const cleanedRule = cleanPiInputPath(rawTrimmed);
    if (!cleanedRule) continue;

    let rulePosix = toLowerPosix(cleanedRule);
    if (rulePosix.startsWith("./")) {
      rulePosix = rulePosix.slice(2);
    }
    const ruleCore = stripTrailingSlashes(rulePosix);
    if (!ruleCore) continue;

    // 1. 绝对路径规则（如 D:/docs/originals/ 或 ~/.ssh/id_rsa 或 D:/docs/*.docx）
    if (isAbsoluteRulePosix(rulePosix)) {
      if (hasWildcard(ruleCore)) {
        const pattern = hadTrailingSlash ? `${ruleCore}/**` : ruleCore;
        const re = globToRegExp(pattern);
        if (candidateAbsList.some((cand) => re.test(cand))) {
          return rawTrimmed;
        }
      } else {
        const prefix = ruleCore.endsWith("/") ? ruleCore.slice(0, -1) : ruleCore;
        const hit = candidateAbsList.some(
          (cand) => cand === prefix || cand.startsWith(`${prefix}/`)
        );
        if (hit) {
          return rawTrimmed;
        }
      }
      continue;
    }

    // 2. 单段文件名或单段目录/通配规则（不含 /，如 .env、.env.*、auth.json、mcp-auth.json）
    if (!ruleCore.includes("/")) {
      if (hasWildcard(ruleCore)) {
        const segRe = globToRegExp(ruleCore);
        const hit = allCandidates.some((cand) => {
          const segments = cand.split("/").filter(Boolean);
          if (hadTrailingSlash) {
            // 目录通配：检查除末尾文件名外的父目录段，或整个路径段
            return segments.some((seg) => segRe.test(seg));
          }
          const baseName = segments[segments.length - 1] || "";
          return segRe.test(baseName) || segments.some((seg) => segRe.test(seg));
        });
        if (hit) {
          return rawTrimmed;
        }
      } else {
        const hit = allCandidates.some((cand) => {
          const segments = cand.split("/").filter(Boolean);
          if (hadTrailingSlash) {
            // 例如 .git/ 或 node_modules/：目标本身是该目录或其内部任意深度的文件
            return segments.includes(ruleCore);
          }
          // 例如 .env 或 auth.json：严格按完整路径段匹配（既匹配任意子目录的 .env 文件，也绝不误伤 my-env-note.md / oauth.json）
          return segments.includes(ruleCore);
        });
        if (hit) {
          return rawTrimmed;
        }
      }
      continue;
    }

    // 3. 多段相对路径规则（如 config/prod/.env、docs/originals/、**/secrets/*.json）
    if (hasWildcard(ruleCore)) {
      const effectiveGlob = hadTrailingSlash ? `${ruleCore}/**` : ruleCore;
      const directRe = globToRegExp(effectiveGlob);
      const nestedRe = effectiveGlob.startsWith("**/")
        ? directRe
        : globToRegExp(`**/${effectiveGlob}`);
      const hit =
        candidateRelList.some((rel) => directRe.test(rel) || nestedRe.test(rel)) ||
        candidateAbsList.some((abs) => nestedRe.test(abs));
      if (hit) {
        return rawTrimmed;
      }
    } else {
      const hit = allCandidates.some((cand) => containsExactSubPath(cand, ruleCore));
      if (hit) {
        return rawTrimmed;
      }
    }
  }

  return null;
}

export default function (pi: ExtensionAPI) {
  // 1. 监听 tool_call：对 write 与 edit 执行敏感路径写保护拦截
  pi.on("tool_call", async (event, ctx) => {
    const toolName = String(event.toolName || "");
    if (toolName !== "write" && toolName !== "edit") {
      return undefined;
    }

    const cfg = loadProtectedPathsConfig();
    if (!cfg.enabled || cfg.paths.length === 0) {
      return undefined;
    }

    const input = (event.input || {}) as Record<string, unknown>;
    const rawTargetPath = String(input.path ?? input.file_path ?? "").trim();
    if (!rawTargetPath) {
      return undefined;
    }

    const matchedRule = matchProtectedPath(rawTargetPath, ctx.cwd, cfg.paths);
    if (!matchedRule) {
      return undefined;
    }

    if (ctx.hasUI) {
      ctx.ui.notify(
        `敏感路径保护：已拦截对「${rawTargetPath}」的修改（命中规则：${matchedRule}）`,
        "warning"
      );
    }

    return {
      block: true,
      reason: `路径 "${rawTargetPath}" 受敏感路径防误写保护（命中规则："${matchedRule}"），禁止修改。若用户确需写入该路径，请提示用户使用 /protect remove ${matchedRule} 或 /protect off 临时解除保护。`,
    };
  });

  // 子代理内部只启用底层写拦截，不重复注册交互管理命令
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  // 2. 注册 /protect 命令：查看状态、开关保护与实时增删规则
  pi.registerCommand("protect", {
    description: "管理敏感路径防误写清单（用法：/protect [on | off | add <规则> | remove <规则>]）",
    handler: async (args, ctx) => {
      const trimmed = (args || "").trim();
      const cfg = loadProtectedPathsConfig();

      if (!trimmed || trimmed.toLowerCase() === "list" || trimmed.toLowerCase() === "status") {
        const stateText = cfg.enabled ? "已开启" : "已关闭";
        const listText =
          cfg.paths.length > 0 ? cfg.paths.join("、") : "（当前无规则）";
        ctx.ui.notify(
          `敏感路径防误写：${stateText}（共 ${cfg.paths.length} 条规则）｜ 保护清单：${listText}`,
          "info"
        );
        return;
      }

      const firstSpaceIdx = trimmed.search(/\s/);
      const subCmd = (firstSpaceIdx === -1 ? trimmed : trimmed.slice(0, firstSpaceIdx)).toLowerCase();
      const restArg = firstSpaceIdx === -1 ? "" : trimmed.slice(firstSpaceIdx + 1).trim();
      const unquotedArg = restArg.replace(/^(['"])(.*)\1$/, "$2").trim();

      if (subCmd === "on") {
        const saved = saveProtectedPathsConfig({ ...cfg, enabled: true });
        ctx.ui.notify(
          `已开启敏感路径防误写保护（当前生效 ${saved.paths.length} 条规则）`,
          "info"
        );
        return;
      }

      if (subCmd === "off") {
        saveProtectedPathsConfig({ ...cfg, enabled: false });
        ctx.ui.notify(
          "已暂时关闭敏感路径防误写保护（可随时通过 /protect on 重新开启）",
          "warning"
        );
        return;
      }

      if (subCmd === "add") {
        if (!unquotedArg) {
          ctx.ui.notify("用法：/protect add <路径或通配规则>（例如：/protect add D:/docs/originals/）", "warning");
          return;
        }
        const targetKey = canonicalRuleKey(unquotedArg);
        if (cfg.paths.some((p) => canonicalRuleKey(p) === targetKey)) {
          ctx.ui.notify(`规则「${unquotedArg}」已在保护清单中`, "info");
          return;
        }
        const saved = saveProtectedPathsConfig({
          enabled: cfg.enabled,
          paths: [...cfg.paths, unquotedArg],
        });
        ctx.ui.notify(
          `已添加敏感路径保护规则：「${unquotedArg}」（当前共 ${saved.paths.length} 条${saved.enabled ? "" : "，注意当前总开关为关闭状态"}）`,
          "info"
        );
        return;
      }

      if (subCmd === "remove" || subCmd === "rm" || subCmd === "del" || subCmd === "delete") {
        if (!unquotedArg) {
          ctx.ui.notify("用法：/protect remove <规则>（例如：/protect remove node_modules/）", "warning");
          return;
        }
        const targetKey = canonicalRuleKey(unquotedArg);
        const targetCore = stripTrailingSlashes(targetKey);
        const beforeCount = cfg.paths.length;
        const nextPaths = cfg.paths.filter((p) => {
          if (p === unquotedArg) return false;
          const pKey = canonicalRuleKey(p);
          if (pKey === targetKey) return false;
          return stripTrailingSlashes(pKey) !== targetCore;
        });

        if (nextPaths.length === beforeCount) {
          ctx.ui.notify(`未在保护清单中找到规则：「${unquotedArg}」`, "warning");
          return;
        }

        const saved = saveProtectedPathsConfig({
          enabled: cfg.enabled,
          paths: nextPaths,
        });
        ctx.ui.notify(
          `已移除保护规则：「${unquotedArg}」（剩余 ${saved.paths.length} 条）`,
          "info"
        );
        return;
      }

      ctx.ui.notify(
        "未知子命令。用法：/protect（查看清单）| /protect add <规则> | /protect remove <规则> | /protect on | /protect off",
        "warning"
      );
    },
  });
}
