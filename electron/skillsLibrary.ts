/**
 * ============================================================
 * 【模块说明】Pi 原生技能库扫描、管理与会话按需能力装载引擎（electron/skillsLibrary.ts）
 * 【核心原则】
 *   1. 100% 走 Pi 官方原生机制（`--no-skills --skill <path>`、`--no-mcp` / `--exclude-tools mcp__<name>__*`、`--no-context-files`），
 *      5 组内置工具（web/browser/codemode/subagent/interactive 合计约 1.4K tok）默认全部常开、由模型按需自选；
 *      绝不修改系统提示词、绝不污染全局 settings.json，确保不同会话之间按需装配完全隔离。
 *   2. 跨 Agent 共享优先：自动发现 `D:\aiwork\agent-shared\skills`（与 DSH 等共享）、`<agent-dir>/skills`、
 *      `pi-plugins/skills`、当前工作区 `.pi/skills` & `.agents/skills` 以及用户自定义外部目录。
 *   3. 所有文件读写与删除（移入回收站）均做 `realpathSync` 目录越界校验；Git 克隆严格 `shell: false`。
 * ============================================================
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildPiChildEnv, resolvePiAgentDir } from './piRpcBridge';

export type BuiltinToolGroupId = 'web' | 'browser' | 'codemode' | 'subagent' | 'interactive';

export const ALL_BUILTIN_TOOL_GROUPS: BuiltinToolGroupId[] = [
  'web',
  'browser',
  'codemode',
  'subagent',
  'interactive',
];

export const TOOL_GROUP_TOOL_NAMES: Record<BuiltinToolGroupId, string[]> = {
  web: ['web_search', 'web_fetch'],
  browser: [
    'builtin_browser_open',
    'builtin_browser_eval',
    'builtin_browser_screenshot',
    'builtin_browser_console',
    'builtin_browser_close',
  ],
  codemode: ['codemode'],
  subagent: ['run_subagent'],
  interactive: ['ask_question', 'update_steps'],
};

export interface SessionLoadout {
  /** 选中的 Skill 目录或 SKILL.md 绝对路径（默认 [] 全不选） */
  skills: string[];
  /**
   * 【仅为兼容历史元数据保留】内置工具分组。
   * 5 组内置工具现已默认全部常开，本字段不再参与启动参数生成与签名判等。
   */
  toolGroups: BuiltinToolGroupId[];
  /** 启用的 MCP 服务名（空数组 = --no-mcp） */
  mcpServers: string[];
  /** 是否加载 AGENTS.md / CLAUDE.md 上下文规则文件 */
  contextFiles: boolean;
}

export type SkillSourceKind = 'shared' | 'agent' | 'plugins' | 'workspace' | 'custom';

export interface SkillSourceEntry {
  dirPath: string;
  kind: SkillSourceKind;
  label: string;
  exists: boolean;
  removable: boolean;
  sharedWithExternal?: boolean;
}

export interface SkillLibraryItem {
  id: string;
  name: string;
  description: string;
  filePath: string;
  dirPath: string;
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  suiteId?: string;
  suiteLabel?: string;
  isSuiteEntry?: boolean;
  bodyChars: number;
  bodyTokensEst: number;
  catalogTokensEst: number;
  assetCount: number;
  starred: boolean;
  sharedWithExternal?: boolean;
}

export interface SkillLibraryResponse {
  skills: SkillLibraryItem[];
  sources: SkillSourceEntry[];
  sharedSkillsDir: string;
}

export interface SkillDetailResult {
  ok: boolean;
  error?: string;
  filePath: string;
  dirPath: string;
  name: string;
  description: string;
  content: string;
  assets: string[];
  sharedWithExternal?: boolean;
}

const DEFAULT_SHARED_SKILLS_DIR = 'D:\\aiwork\\agent-shared\\skills';

function getElectronShell(): { trashItem?: (fullPath: string) => Promise<void> } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    return electron?.shell || null;
  } catch {
    return null;
  }
}

function normKey(p: string): string {
  return path.resolve(p).replace(/\//g, '\\').toLowerCase();
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function getSharedSkillsDir(): string {
  return DEFAULT_SHARED_SKILLS_DIR;
}

/** 规范化并去重 SessionLoadout，保证跨模块对比与序列化 100% 稳定 */
export function normalizeSessionLoadout(raw?: Partial<SessionLoadout> | null): SessionLoadout {
  const skillsSet = new Map<string, string>();
  if (Array.isArray(raw?.skills)) {
    for (const s of raw.skills) {
      if (typeof s !== 'string' || !s.trim()) continue;
      const abs = path.resolve(s.trim());
      const k = normKey(abs);
      if (!skillsSet.has(k)) skillsSet.set(k, abs);
    }
  }
  const skills = Array.from(skillsSet.values()).sort((a, b) =>
    normKey(a).localeCompare(normKey(b))
  );

  const validGroupSet = new Set<string>(ALL_BUILTIN_TOOL_GROUPS);
  const groupSet = new Set<BuiltinToolGroupId>(
    Array.isArray(raw?.toolGroups) ? [] : ALL_BUILTIN_TOOL_GROUPS
  );
  if (Array.isArray(raw?.toolGroups)) {
    for (const g of raw.toolGroups) {
      if (typeof g === 'string' && validGroupSet.has(g)) {
        groupSet.add(g as BuiltinToolGroupId);
      }
    }
  }
  const toolGroups = ALL_BUILTIN_TOOL_GROUPS.filter((g) => groupSet.has(g));

  const mcpSet = new Set<string>();
  if (Array.isArray(raw?.mcpServers)) {
    for (const m of raw.mcpServers) {
      if (typeof m === 'string' && m.trim()) {
        mcpSet.add(m.trim());
      }
    }
  }
  const mcpServers = Array.from(mcpSet).sort();

  const contextFiles = typeof raw?.contextFiles === 'boolean' ? raw.contextFiles : true;

  return { skills, toolGroups, mcpServers, contextFiles };
}

/**
 * 生成用于快速判等的稳定签名字符串。
 * 仅关注 skills / mcpServers / contextFiles：toolGroups 已不影响启动参数，
 * 避免旧会话元数据中 toolGroups 的差异触发无效重启。
 */
export function getSessionLoadoutSignature(loadout: SessionLoadout): string {
  const norm = normalizeSessionLoadout(loadout);
  return JSON.stringify({
    s: norm.skills.map((p) => normKey(p)),
    m: norm.mcpServers,
    c: norm.contextFiles,
  });
}

export function areSessionLoadoutsEqual(a?: SessionLoadout | null, b?: SessionLoadout | null): boolean {
  return (
    getSessionLoadoutSignature(normalizeSessionLoadout(a)) ===
    getSessionLoadoutSignature(normalizeSessionLoadout(b))
  );
}

/**
 * 将 SessionLoadout 翻译为 100% Pi 官方原生 CLI 启动参数与环境变量：
 * - Skills：`--no-skills` + 对每个选中项传 `--skill <path>`（零污染全局 settings.json）
 * - 内置工具包：5 组内置工具默认全部常开（不再 `--exclude-tools` 屏蔽，`codemode` 沿用 Pi 原生 settings.json 开关）
 * - MCP：未勾选任何服务传 `--no-mcp`（零后台子进程）；部分勾选时对其余服务追加 `mcp__<name>__*` 排除
 * - 上下文规则文件：关闭时传 `--no-context-files`
 */
export function buildPiLaunchOverridesForLoadout(
  rawLoadout: SessionLoadout,
  allConfiguredMcpNames: string[],
  defaultSafetyMode: 'auto' | 'guard' | 'plan' = 'auto'
): { extraCliArgs: string[]; extraEnv: Record<string, string> } {
  const loadout = normalizeSessionLoadout(rawLoadout);
  const extraCliArgs: string[] = [];
  const excludedTools: string[] = [];

  // 1. Skills：先关闭自动发现，再按选中列表显式挂载
  extraCliArgs.push('--no-skills');
  for (const skillPath of loadout.skills) {
    try {
      if (fs.existsSync(skillPath)) {
        extraCliArgs.push('--skill', skillPath);
      }
    } catch {
      // 忽略已失效的路径
    }
  }

  // 2. 5 组内置工具：默认全部常开，由模型按需自选（不做任何屏蔽）

  // 3. MCP 服务隔离
  if (loadout.mcpServers.length === 0) {
    extraCliArgs.push('--no-mcp');
  } else {
    // 与 Pi 上游 pi-mcp/dist/naming.js 的 createMcpToolName 保持一致：非 [A-Za-z0-9_] 字符统一替换为 `_`
    const sanitizeMcpName = (n: string) => n.replace(/[^A-Za-z0-9_]/g, '_');
    const selectedMcp = new Set(loadout.mcpServers);
    const selectedSanitized = new Set(loadout.mcpServers.map(sanitizeMcpName));
    for (const name of allConfiguredMcpNames) {
      if (!name || selectedMcp.has(name)) continue;
      const sanitized = sanitizeMcpName(name);
      // 若归一化后与某个已选服务撞名（如 foo-bar 与 foo_bar），不排除以免误伤已选服务
      if (selectedSanitized.has(sanitized)) continue;
      excludedTools.push(`mcp__${sanitized}__*`);
      if (sanitized !== name) {
        // 双保险：同时排除原始名模式
        excludedTools.push(`mcp__${name}__*`);
      }
    }
  }

  // 4. 规则文件（AGENTS.md / CLAUDE.md）
  if (!loadout.contextFiles) {
    extraCliArgs.push('--no-context-files');
  }

  if (excludedTools.length > 0) {
    extraCliArgs.push('--exclude-tools', Array.from(new Set(excludedTools)).join(','));
  }

  const extraEnv: Record<string, string> = {
    PI_SHELL_DEFAULT_MODE: defaultSafetyMode,
    PI_SHELL_EXCLUDED_TOOLS: Array.from(new Set(excludedTools)).join(','),
  };

  return { extraCliArgs, extraEnv };
}

/** 解析 SKILL.md 顶部 YAML Frontmatter 中的 name 与 description（支持单行与多行折行描述） */
export function parseSkillFrontmatter(content: string, fallbackName: string): {
  name: string;
  description: string;
} {
  let name = fallbackName;
  let description = '';

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const lines = fmMatch[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nameM = line.match(/^name:\s*(.+)$/);
      if (nameM) {
        name = nameM[1].trim().replace(/^["']|["']$/g, '');
        continue;
      }
      const descM = line.match(/^description:\s*(.*)$/);
      if (descM) {
        const inline = descM[1].trim();
        if (inline && inline !== '|' && inline !== '>') {
          description = inline.replace(/^["']|["']$/g, '');
        } else {
          // 收集缩进多行描述
          const parts: string[] = [];
          while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
            i += 1;
            parts.push(lines[i].trim());
          }
          description = parts.join(' ').trim();
        }
      }
    }
  }

  if (!description) {
    const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    const firstLine = body
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .find((l) => l.length > 0);
    description = firstLine ? firstLine.slice(0, 160) : '原生 Agent 技能说明文档';
  }

  return { name: name || fallbackName, description };
}

/** 递归统计某个 Skill 目录内除 SKILL.md 之外的附属资源文件数量（附带文件清单） */
function collectSkillAssets(skillDir: string, maxList = 40): { count: number; samples: string[] } {
  let count = 0;
  const samples: string[] = [];
  const visited = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    const rp = normKey(safeRealpath(dir));
    if (visited.has(rp)) return;
    visited.add(rp);

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          if (st.isDirectory()) {
            walk(full, depth + 1);
          } else if (st.isFile()) {
            if (depth === 0 && entry.name.toLowerCase() === 'skill.md') continue;
            count += 1;
            if (samples.length < maxList) {
              samples.push(path.relative(skillDir, full).replace(/\\/g, '/'));
            }
          }
        } catch {
          // 忽略坏链
        }
      } else if (entry.isFile()) {
        if (depth === 0 && entry.name.toLowerCase() === 'skill.md') continue;
        count += 1;
        if (samples.length < maxList) {
          samples.push(path.relative(skillDir, full).replace(/\\/g, '/'));
        }
      }
    }
  };

  walk(skillDir, 0);
  return { count, samples };
}

/** 从 settings.json 的 packages 解析本地包内挂载的 skills 目录（如 ..\pi-plugins\skills） */
function discoverLocalPackageSkillDirs(agentDir: string): Array<{ dirPath: string; label: string }> {
  const result: Array<{ dirPath: string; label: string }> = [];
  const settingsPath = path.join(agentDir, 'settings.json');
  if (!fs.existsSync(settingsPath)) return result;

  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
    const pkgs = Array.isArray(raw.packages) ? raw.packages : [];
    for (const item of pkgs) {
      const src =
        typeof item === 'string'
          ? item.trim()
          : item && typeof item === 'object' && typeof (item as { source?: unknown }).source === 'string'
            ? String((item as { source: string }).source).trim()
            : '';
      if (!src || /^(?:npm:|git:|https?:|ssh:)/i.test(src)) continue;
      const expanded = src.startsWith('~')
        ? path.join(os.homedir(), src.slice(1).replace(/^[\\/]/, ''))
        : src;
      const pkgDir = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(agentDir, expanded);
      const skillsDir = path.join(pkgDir, 'skills');
      if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
        result.push({ dirPath: skillsDir, label: path.basename(pkgDir) || '本地包' });
      }
    }
  } catch {
    // 忽略损坏配置
  }
  return result;
}

/** 构造所有可扫描的技能来源目录列表（顺序决定去重优先级：公共库 > Pi内置 > 本地包 > 工作区 > 自定义） */
export function resolveSkillSources(
  workspaceCwd?: string,
  customSourceDirs: string[] = []
): SkillSourceEntry[] {
  const agentDir = resolvePiAgentDir();
  const sources: SkillSourceEntry[] = [];
  const seenReal = new Set<string>();

  const pushSource = (entry: SkillSourceEntry) => {
    const resolved = path.resolve(entry.dirPath);
    const exists = (() => {
      try {
        return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
      } catch {
        return false;
      }
    })();
    const key = exists ? normKey(safeRealpath(resolved)) : normKey(resolved);
    if (seenReal.has(key)) return;
    seenReal.add(key);
    sources.push({ ...entry, dirPath: resolved, exists });
  };

  // 1. D 盘跨 Agent 公共技能库（与 DSH 等共享）
  if (fs.existsSync(DEFAULT_SHARED_SKILLS_DIR) || fs.existsSync('D:\\aiwork')) {
    pushSource({
      dirPath: DEFAULT_SHARED_SKILLS_DIR,
      kind: 'shared',
      label: 'D盘公共 · DSH共享',
      exists: false,
      removable: false,
      sharedWithExternal: true,
    });
  }

  // 2. Pi 本机自带技能目录
  pushSource({
    dirPath: path.join(agentDir, 'skills'),
    kind: 'agent',
    label: 'Pi 内置',
    exists: false,
    removable: false,
  });

  // 3. 本地 Pi Package（例如 ..\pi-plugins\skills）
  for (const pkg of discoverLocalPackageSkillDirs(agentDir)) {
    pushSource({
      dirPath: pkg.dirPath,
      kind: 'plugins',
      label: pkg.label,
      exists: false,
      removable: false,
    });
  }

  // 4. 当前工作区专属技能目录
  if (workspaceCwd && fs.existsSync(workspaceCwd)) {
    const wsPiSkills = path.join(workspaceCwd, '.pi', 'skills');
    const wsAgentsSkills = path.join(workspaceCwd, '.agents', 'skills');
    if (fs.existsSync(wsPiSkills)) {
      pushSource({
        dirPath: wsPiSkills,
        kind: 'workspace',
        label: '当前工作区 (.pi)',
        exists: true,
        removable: false,
      });
    }
    if (fs.existsSync(wsAgentsSkills)) {
      pushSource({
        dirPath: wsAgentsSkills,
        kind: 'workspace',
        label: '当前工作区 (.agents)',
        exists: true,
        removable: false,
      });
    }
  }

  // 5. 用户自定义的外部技能目录
  for (const rawDir of customSourceDirs) {
    if (!rawDir || !rawDir.trim()) continue;
    const resolved = path.resolve(rawDir.trim());
    pushSource({
      dirPath: resolved,
      kind: 'custom',
      label: path.basename(resolved) || resolved,
      exists: false,
      removable: true,
    });
  }

  return sources;
}

/** 识别知名套件归组（如 OfficeCLI 办公套件），方便前端以清爽折叠套件呈现 */
function detectSkillSuite(skillName: string, folderName: string): {
  suiteId?: string;
  suiteLabel?: string;
  isSuiteEntry?: boolean;
} {
  const lower = (skillName || folderName).toLowerCase();
  if (lower === 'officecli') {
    return { suiteId: 'officecli', suiteLabel: 'OfficeCLI 办公套件', isSuiteEntry: true };
  }
  if (lower.startsWith('officecli-') || lower === 'morph-ppt' || lower.startsWith('morph-ppt-')) {
    return { suiteId: 'officecli', suiteLabel: 'OfficeCLI 办公套件', isSuiteEntry: false };
  }
  return {};
}

/** 全量扫描所有已注册来源目录中的 SKILL.md，返回带 Token 估算、资源数、套件归组与星标的清单 */
export function listSkillsLibrary(
  workspaceCwd?: string,
  customSourceDirs: string[] = [],
  starredSkillDirs: string[] = []
): SkillLibraryResponse {
  const sources = resolveSkillSources(workspaceCwd, customSourceDirs);
  const starredSet = new Set(starredSkillDirs.map((p) => normKey(safeRealpath(p))));
  const skills: SkillLibraryItem[] = [];
  const seenSkillRealPaths = new Set<string>();

  const scanRoot = (src: SkillSourceEntry) => {
    if (!src.exists) return;
    const visitedDirs = new Set<string>();

    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      const realDir = safeRealpath(dir);
      const realDirKey = normKey(realDir);
      if (visitedDirs.has(realDirKey)) return;
      visitedDirs.add(realDirKey);

      const skillFile = path.join(dir, 'SKILL.md');
      if (fs.existsSync(skillFile)) {
        const realFileKey = normKey(safeRealpath(skillFile));
        if (!seenSkillRealPaths.has(realFileKey)) {
          seenSkillRealPaths.add(realFileKey);
          try {
            const content = fs.readFileSync(skillFile, 'utf-8');
            const folderName = path.basename(dir);
            const { name, description } = parseSkillFrontmatter(content, folderName);
            const bodyChars = content.length;
            const bodyTokensEst = Math.max(1, Math.round(bodyChars / 3.5));
            const catalogTokensEst = Math.max(
              1,
              Math.round((name.length + description.length + skillFile.length + 60) / 3.5)
            );
            const { count: assetCount } = collectSkillAssets(dir, 1);
            const suite = detectSkillSuite(name, folderName);
            const absDir = path.resolve(dir);

            skills.push({
              id: realDirKey,
              name,
              description,
              filePath: path.resolve(skillFile),
              dirPath: absDir,
              sourceKind: src.kind,
              sourceLabel: src.label,
              ...suite,
              bodyChars,
              bodyTokensEst,
              catalogTokensEst,
              assetCount,
              starred: starredSet.has(realDirKey) || starredSet.has(normKey(absDir)),
              sharedWithExternal: src.sharedWithExternal,
            });
          } catch {
            // 忽略单个损坏 SKILL.md
          }
        }
        // 找到 SKILL.md 后不再往其内部子目录递归，避免把 reference/ 里的样例 md 误当成独立 Skill
        return;
      }

      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          try {
            if (fs.statSync(full).isDirectory()) {
              walk(full, depth + 1);
            }
          } catch {
            // 忽略无效软链
          }
        }
      }
    };

    walk(src.dirPath, 0);
  };

  for (const src of sources) {
    scanRoot(src);
  }

  // 稳定排序：星标优先 -> 套件总入口优先 -> 来源顺序 -> 字母序
  const sourceOrder: Record<SkillSourceKind, number> = {
    shared: 0,
    agent: 1,
    plugins: 2,
    workspace: 3,
    custom: 4,
  };
  skills.sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (a.suiteId === b.suiteId && a.isSuiteEntry !== b.isSuiteEntry) {
      return a.isSuiteEntry ? -1 : 1;
    }
    if (sourceOrder[a.sourceKind] !== sourceOrder[b.sourceKind]) {
      return sourceOrder[a.sourceKind] - sourceOrder[b.sourceKind];
    }
    return a.name.localeCompare(b.name);
  });

  return {
    skills,
    sources,
    sharedSkillsDir: DEFAULT_SHARED_SKILLS_DIR,
  };
}

/** 校验目标路径严格位于已授权技能来源目录之内（realpath 防软链越界逃逸） */
function findContainingSource(
  targetPath: string,
  sources: SkillSourceEntry[]
): SkillSourceEntry | null {
  const realTarget = normKey(safeRealpath(targetPath));
  for (const src of sources) {
    if (!src.exists) continue;
    const realRoot = normKey(safeRealpath(src.dirPath)).replace(/\\+$/, '');
    if (realTarget === realRoot || realTarget.startsWith(`${realRoot}\\`)) {
      return src;
    }
  }
  return null;
}

/** 读取指定 SKILL.md 详情与附属资源清单 */
export function readSkillDetail(
  filePath: string,
  workspaceCwd?: string,
  customSourceDirs: string[] = []
): SkillDetailResult {
  const resolved = path.resolve(filePath || '');
  const dirPath = path.dirname(resolved);
  const sources = resolveSkillSources(workspaceCwd, customSourceDirs);
  const owner = findContainingSource(resolved, sources);
  if (!owner || path.basename(resolved).toLowerCase() !== 'skill.md') {
    return {
      ok: false,
      error: '目标路径不在已纳管的技能目录中',
      filePath: resolved,
      dirPath,
      name: '',
      description: '',
      content: '',
      assets: [],
    };
  }
  try {
    const content = fs.readFileSync(resolved, 'utf-8');
    const { name, description } = parseSkillFrontmatter(content, path.basename(dirPath));
    const { samples } = collectSkillAssets(dirPath, 60);
    return {
      ok: true,
      filePath: resolved,
      dirPath,
      name,
      description,
      content,
      assets: samples,
      sharedWithExternal: owner.sharedWithExternal,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '读取 SKILL.md 失败',
      filePath: resolved,
      dirPath,
      name: '',
      description: '',
      content: '',
      assets: [],
    };
  }
}

/** 原子保存编辑后的 SKILL.md */
export function saveSkillDetail(
  filePath: string,
  content: string,
  workspaceCwd?: string,
  customSourceDirs: string[] = []
): { ok: boolean; error?: string } {
  const resolved = path.resolve(filePath || '');
  const sources = resolveSkillSources(workspaceCwd, customSourceDirs);
  const owner = findContainingSource(resolved, sources);
  if (!owner || path.basename(resolved).toLowerCase() !== 'skill.md') {
    return { ok: false, error: '目标文件不在已纳管的技能目录中，拒绝写入' };
  }
  try {
    const tmp = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, content, 'utf-8');
    try {
      fs.renameSync(tmp, resolved);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // 忽略
      }
      fs.writeFileSync(resolved, content, 'utf-8');
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '保存 SKILL.md 失败' };
  }
}

/** 在指定来源根目录下新建一份符合 Agent Skills 规范的空白 Skill */
export function createBlankSkill(
  rawName: string,
  description: string,
  targetRootDir?: string,
  workspaceCwd?: string,
  customSourceDirs: string[] = []
): { ok: boolean; filePath?: string; dirPath?: string; error?: string } {
  const slug = (rawName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug) {
    return { ok: false, error: '技能标识仅支持小写字母、数字和连字符（例如 pdf-helper）' };
  }

  const agentSkillsDir = path.join(resolvePiAgentDir(), 'skills');
  const preferredRoot =
    targetRootDir && targetRootDir.trim()
      ? path.resolve(targetRootDir.trim())
      : fs.existsSync(DEFAULT_SHARED_SKILLS_DIR)
        ? DEFAULT_SHARED_SKILLS_DIR
        : agentSkillsDir;

  // 允许写入默认共享库、Pi 内置目录或已注册来源目录
  const sources = resolveSkillSources(workspaceCwd, customSourceDirs);
  const allowedRootKeys = new Set<string>([
    normKey(DEFAULT_SHARED_SKILLS_DIR),
    normKey(agentSkillsDir),
    ...sources.map((s) => normKey(s.dirPath)),
  ]);
  if (!allowedRootKeys.has(normKey(preferredRoot))) {
    return { ok: false, error: '目标目录不是合法的技能库根目录' };
  }

  try {
    fs.mkdirSync(preferredRoot, { recursive: true });
    const skillDir = path.join(preferredRoot, slug);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (fs.existsSync(skillFile)) {
      return { ok: false, error: `技能「${slug}」已存在，请换一个名称` };
    }
    fs.mkdirSync(skillDir, { recursive: true });
    const cleanDesc = (description || '').trim() || `处理 ${slug} 相关任务的专用操作指南与最佳实践。`;
    const safeDesc = cleanDesc.replace(/"/g, '\\"');
    const template = `---\nname: ${slug}\ndescription: "${safeDesc}"\n---\n\n# ${slug}\n\n## 适用场景\n\n当用户提出与 ${slug} 相关的任务时，遵循以下流程与规范。\n\n## 执行步骤\n\n1. 先明确输入与目标产物；\n2. 优先使用已有工具完成核心操作；\n3. 完成后做基础质量校验并清晰汇报结果。\n`;
    fs.writeFileSync(skillFile, template, 'utf-8');
    return { ok: true, filePath: skillFile, dirPath: skillDir };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '创建空白技能失败' };
  }
}

/** 安全解析本机 git 可执行文件（零 shell: true） */
function resolveGitExecutable(): string {
  if (process.platform === 'win32') {
    const candidates = [
      'D:\\aiwork\\dev-env\\PortableGit\\cmd\\git.exe',
      'D:\\aiwork\\dev-env\\PortableGit\\bin\\git.exe',
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\bin\\git.exe',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return 'git';
}

/** 通过 Git 仓库导入技能到 D 盘共享库（或 Pi 内置目录），严格零 shell: true */
export async function importSkillFromGit(
  rawUrl: string,
  targetRootDir?: string
): Promise<{ ok: boolean; importedDir?: string; discoveredCount?: number; error?: string }> {
  let repoUrl = (rawUrl || '').trim();
  if (!repoUrl) {
    return { ok: false, error: '请输入有效的 Git 仓库地址（如 https://github.com/owner/repo）' };
  }
  // 支持简写 owner/repo 自动补齐为 GitHub HTTPS 地址
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoUrl)) {
    repoUrl = `https://github.com/${repoUrl}.git`;
  }
  if (!/^(?:https?:\/\/|git@)/i.test(repoUrl)) {
    return { ok: false, error: '仅支持 https://、http://、git@ 或 owner/repo 格式仓库地址' };
  }

  const repoNameMatch = repoUrl.match(/\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  const rawRepoName = (repoNameMatch?.[1] || 'imported-skill')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const folderName = rawRepoName || `skill-${Date.now()}`;

  const destRoot =
    targetRootDir && targetRootDir.trim()
      ? path.resolve(targetRootDir.trim())
      : fs.existsSync(DEFAULT_SHARED_SKILLS_DIR)
        ? DEFAULT_SHARED_SKILLS_DIR
        : path.join(resolvePiAgentDir(), 'skills');

  try {
    fs.mkdirSync(destRoot, { recursive: true });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '无法创建技能目录' };
  }

  let targetDir = path.join(destRoot, folderName);
  if (fs.existsSync(targetDir)) {
    targetDir = path.join(destRoot, `${folderName}-${Date.now().toString(36).slice(-4)}`);
  }

  const gitBin = resolveGitExecutable();
  return new Promise((resolve) => {
    execFile(
      gitBin,
      ['clone', '--depth', '1', '--', repoUrl, targetDir],
      {
        encoding: 'utf-8',
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: buildPiChildEnv(),
      },
      (err, _stdout, stderr) => {
        if (err) {
          try {
            if (fs.existsSync(targetDir)) {
              fs.rmSync(targetDir, { recursive: true, force: true });
            }
          } catch {
            // 忽略
          }
          const detail = (stderr || err.message || '').trim().split(/\r?\n/).slice(-3).join(' ');
          resolve({ ok: false, error: `Git 克隆失败：${detail || '请检查网络或代理设置'}` });
          return;
        }
        // 统计克隆目录下发现的 SKILL.md 数量
        let found = 0;
        const countWalk = (d: string, depth: number) => {
          if (depth > 3) return;
          if (fs.existsSync(path.join(d, 'SKILL.md'))) {
            found += 1;
            return;
          }
          try {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
              if (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules') {
                countWalk(path.join(d, e.name), depth + 1);
              }
            }
          } catch {
            // 忽略
          }
        };
        countWalk(targetDir, 0);
        resolve({ ok: true, importedDir: targetDir, discoveredCount: found });
      }
    );
  });
}

/** 安全删除单个技能目录（必须位于已纳管来源根目录的子目录内，且严格移入 Windows 回收站） */
export async function deleteSkillFolder(
  dirPath: string,
  workspaceCwd?: string,
  customSourceDirs: string[] = []
): Promise<{ ok: boolean; error?: string }> {
  const resolved = path.resolve(dirPath || '');
  const sources = resolveSkillSources(workspaceCwd, customSourceDirs);
  const owner = findContainingSource(resolved, sources);
  if (!owner) {
    return { ok: false, error: '目标目录不在已纳管的技能来源中，拒绝删除' };
  }
  // 严禁误删整个来源根目录
  if (normKey(safeRealpath(resolved)) === normKey(safeRealpath(owner.dirPath))) {
    return { ok: false, error: '不能直接删除整个技能根目录，仅允许删除单个技能文件夹' };
  }
  if (!fs.existsSync(path.join(resolved, 'SKILL.md'))) {
    return { ok: false, error: '目标目录不包含 SKILL.md，已取消删除以防误删普通文件夹' };
  }

  try {
    const shell = getElectronShell();
    if (shell?.trashItem) {
      await shell.trashItem(resolved);
    } else {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '移入回收站失败' };
  }
}
