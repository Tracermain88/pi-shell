/**
 * ============================================================
 * 【模块说明】Pi 原生 Prompt 模板库（prompts/*.md）与外部工具一键接力（electron/promptTemplatesAndApps.ts）
 * 【核心职责】
 *   1. 管理 PI_CODING_AGENT_DIR/prompts/*.md 原生斜杠指令模板（写入即可在输入框输入 `/模板名` 原生触发）；
 *   2. Windows 外部开发工具接力：一键在 VS Code / Windows Terminal / 资源管理器中打开工作区或文件。
 * ============================================================
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { shell } from 'electron';
import { resolvePiAgentDir } from './piRpcBridge';

export interface NativePromptTemplate {
  name: string;
  fileName: string;
  filePath: string;
  description: string;
  content: string;
  updatedAt: number;
}

function getPromptsDir(): string {
  const dir = path.join(resolvePiAgentDir(), 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 清理模板文件名，保持与 Pi 原生 /斜杠命令完全兼容 */
function sanitizeTemplateName(raw: string): string {
  return raw
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[/\\:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

const WINDOWS_RESERVED_TEMPLATE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** 从 Markdown 提取简短描述（优先读取 YAML frontmatter 的 description 字段，其次取正文首行） */
function extractPromptDescription(rawContent: string): string {
  const content = rawContent.replace(/^\uFEFF/, '');
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (fmMatch) {
    const descLine = /^\s*description:\s*(.+?)\s*$/m.exec(fmMatch[1]);
    if (descLine?.[1]) {
      const unquoted = descLine[1].trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
      if (unquoted) {
        return unquoted.slice(0, 80);
      }
    }
  }
  const cleaned = fmMatch ? content.slice(fmMatch[0].length).trim() : content.trim();
  const firstLine = cleaned.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  return firstLine.replace(/^#+\s*/, '').trim().slice(0, 80);
}

/** 原子写入 UTF-8 文本文件（兼容 Windows 杀软短时文件锁回退） */
function writeTextFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // 忽略临时文件清理异常
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EBUSY') {
      fs.writeFileSync(filePath, content, 'utf8');
      return;
    }
    throw err;
  }
}

/** 列出 PI_CODING_AGENT_DIR/prompts/ 下所有原生 .md 指令模板 */
export function listPromptTemplates(): NativePromptTemplate[] {
  const dir = getPromptsDir();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const list: NativePromptTemplate[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const filePath = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      list.push({
        name: entry.name.replace(/\.md$/i, ''),
        fileName: entry.name,
        filePath,
        description: extractPromptDescription(content) || '无描述',
        content,
        updatedAt: stat.mtimeMs,
      });
    } catch {
      // 忽略单文件读取错误
    }
  }

  list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return list;
}

/** 新建或更新一条原生 Prompt 模板（写入 <agent-dir>/prompts/<name>.md） */
export function savePromptTemplate(
  rawName: string,
  content: string,
  previousFileName?: string
): { success: boolean; template?: NativePromptTemplate; error?: string } {
  const cleanName = sanitizeTemplateName(rawName);
  if (!cleanName || /^\.+$/.test(cleanName)) {
    return { success: false, error: '请输入合法的模板名称（如 review、explain）' };
  }
  if (WINDOWS_RESERVED_TEMPLATE_NAME.test(cleanName)) {
    return { success: false, error: `"${cleanName}" 是系统保留设备名，请更换其他模板名称` };
  }
  const dir = getPromptsDir();
  const fileName = `${cleanName}.md`;
  const filePath = path.join(dir, fileName);

  try {
    const prevBase = previousFileName ? path.basename(previousFileName) : '';
    const oldPath = prevBase ? path.join(dir, prevBase) : '';
    const isSameLogicalTarget =
      Boolean(prevBase) &&
      (process.platform === 'win32'
        ? prevBase.toLowerCase() === fileName.toLowerCase()
        : prevBase === fileName);

    if (!isSameLogicalTarget && fs.existsSync(filePath)) {
      return {
        success: false,
        error: `模板 "/${cleanName}" 已存在，请更换名称或直接编辑现有模板`,
      };
    }

    const isCaseOnlyRename =
      Boolean(prevBase) &&
      prevBase !== fileName &&
      process.platform === 'win32' &&
      prevBase.toLowerCase() === fileName.toLowerCase();

    if (isCaseOnlyRename && fs.existsSync(oldPath)) {
      // Windows NTFS 大小写不敏感：先 rename 再写入，绝不 unlink 同文件！
      fs.renameSync(oldPath, filePath);
    }

    writeTextFileAtomic(filePath, content);

    if (
      prevBase &&
      prevBase !== fileName &&
      !isCaseOnlyRename &&
      fs.existsSync(oldPath)
    ) {
      fs.unlinkSync(oldPath);
    }
    const stat = fs.statSync(filePath);
    return {
      success: true,
      template: {
        name: cleanName,
        fileName,
        filePath,
        description: extractPromptDescription(content) || '无描述',
        content,
        updatedAt: stat.mtimeMs,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '保存模板失败',
    };
  }
}

/** 删除原生 Prompt 模板（移入回收站防误删） */
export async function deletePromptTemplate(
  fileName: string
): Promise<{ success: boolean; error?: string }> {
  const dir = getPromptsDir();
  const target = path.join(dir, path.basename(fileName));
  if (!fs.existsSync(target)) {
    return { success: true };
  }
  try {
    await shell.trashItem(target);
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '删除模板失败',
    };
  }
}

export type PaidWebSearchProvider = 'bocha' | 'tavily' | 'brave';
export type WebSearchProvider = 'free' | PaidWebSearchProvider;

export interface WebSearchConfigStatus {
  provider: WebSearchProvider;
  configured: boolean;
  maskedKey: string;
  maskedKeys?: Partial<Record<PaidWebSearchProvider, string>>;
  envSource?: string;
  configPath: string;
}

const PAID_SEARCH_PROVIDERS: PaidWebSearchProvider[] = ['bocha', 'tavily', 'brave'];
const WEB_SEARCH_ENV_BY_PROVIDER: Record<PaidWebSearchProvider, string> = {
  bocha: 'BOCHA_API_KEY',
  tavily: 'TAVILY_API_KEY',
  brave: 'BRAVE_API_KEY',
};

function isPaidSearchProvider(p: unknown): p is PaidWebSearchProvider {
  return p === 'bocha' || p === 'tavily' || p === 'brave';
}

function getWebSearchConfigPath(): string {
  const dir = resolvePiAgentDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'pi-shell-web-search.json');
}

function maskKeySafe(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••';
  return `${s.slice(0, 4)}•••${s.slice(-4)}`;
}

/** 读取磁盘上的联网搜索分桶配置（自动兼容迁移旧版单 apiKey 结构并剥离 UTF-8 BOM） */
function readWebSearchConfigDoc(configPath: string): {
  exists: boolean;
  provider: WebSearchProvider;
  apiKeys: Partial<Record<PaidWebSearchProvider, string>>;
} {
  const apiKeys: Partial<Record<PaidWebSearchProvider, string>> = {};
  if (!fs.existsSync(configPath)) {
    return { exists: false, provider: 'free', apiKeys };
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) {
      return { exists: false, provider: 'free', apiKeys };
    }
    const parsed = JSON.parse(raw) as {
      provider?: unknown;
      apiKey?: unknown;
      apiKeys?: Record<string, unknown>;
    };
    const provider: WebSearchProvider = isPaidSearchProvider(parsed.provider)
      ? parsed.provider
      : 'free';

    if (parsed.apiKeys && typeof parsed.apiKeys === 'object' && !Array.isArray(parsed.apiKeys)) {
      for (const p of PAID_SEARCH_PROVIDERS) {
        const val = parsed.apiKeys[p];
        if (typeof val === 'string' && val.trim()) {
          apiKeys[p] = val.trim();
        }
      }
    }

    // 兼容旧版 { provider: 'bocha', apiKey: '...' } 单字段结构，仅绑定到该原归属厂商，绝不跨厂商污染
    const legacyKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
    if (legacyKey && provider !== 'free' && !apiKeys[provider]) {
      apiKeys[provider] = legacyKey;
    }

    return { exists: true, provider, apiKeys };
  } catch {
    return { exists: false, provider: 'free', apiKeys };
  }
}

/** 探测进程环境变量中的联网搜索密钥 */
function readWebSearchEnvMap(): Partial<
  Record<PaidWebSearchProvider, { key: string; envVar: string }>
> {
  const map: Partial<Record<PaidWebSearchProvider, { key: string; envVar: string }>> = {};
  for (const p of PAID_SEARCH_PROVIDERS) {
    const envVar = WEB_SEARCH_ENV_BY_PROVIDER[p];
    const val = process.env[envVar];
    if (typeof val === 'string' && val.trim()) {
      map[p] = { key: val.trim(), envVar };
    }
  }
  return map;
}

/** 读取联网搜索配置状态（脱敏返回，绝不向前端暴露明文 API Key） */
export function getWebSearchConfigStatus(): WebSearchConfigStatus {
  const configPath = getWebSearchConfigPath();
  const doc = readWebSearchConfigDoc(configPath);
  const envMap = readWebSearchEnvMap();

  const maskedKeys: Partial<Record<PaidWebSearchProvider, string>> = {};
  for (const p of PAID_SEARCH_PROVIDERS) {
    const saved = doc.apiKeys[p];
    if (saved) {
      maskedKeys[p] = maskKeySafe(saved);
    }
  }

  if (doc.exists) {
    if (doc.provider === 'free') {
      return {
        provider: 'free',
        configured: true,
        maskedKey: '',
        maskedKeys,
        configPath,
      };
    }

    const savedKey = doc.apiKeys[doc.provider] || '';
    const envHit = !savedKey ? envMap[doc.provider] : undefined;
    const effectiveKey = savedKey || envHit?.key || '';
    if (envHit && !maskedKeys[doc.provider]) {
      maskedKeys[doc.provider] = maskKeySafe(envHit.key);
    }
    return {
      provider: doc.provider,
      configured: Boolean(effectiveKey),
      maskedKey: maskKeySafe(effectiveKey),
      maskedKeys,
      envSource: envHit?.envVar,
      configPath,
    };
  }

  // 无磁盘配置文件时：同步检测环境变量（与 web-tools.ts 默认探测顺序保持一致）
  for (const p of PAID_SEARCH_PROVIDERS) {
    const envHit = envMap[p];
    if (envHit) {
      maskedKeys[p] = maskKeySafe(envHit.key);
    }
  }
  for (const p of PAID_SEARCH_PROVIDERS) {
    const envHit = envMap[p];
    if (envHit) {
      return {
        provider: p,
        configured: true,
        maskedKey: maskKeySafe(envHit.key),
        maskedKeys,
        envSource: envHit.envVar,
        configPath,
      };
    }
  }

  return {
    provider: 'free',
    configured: true,
    maskedKey: '',
    maskedKeys,
    configPath,
  };
}

/** 保存联网搜索服务商与按厂商分桶的 API Key（切回免费源保留已存分桶密钥，绝不跨厂商串用密钥） */
export function saveWebSearchConfig(opts: {
  provider: WebSearchProvider;
  apiKey?: string;
  clearKey?: boolean;
}): { success: boolean; status: WebSearchConfigStatus; error?: string } {
  const configPath = getWebSearchConfigPath();
  try {
    const doc = readWebSearchConfigDoc(configPath);
    const envMap = readWebSearchEnvMap();
    const nextKeys: Partial<Record<PaidWebSearchProvider, string>> = { ...doc.apiKeys };

    const provider: WebSearchProvider = isPaidSearchProvider(opts?.provider)
      ? opts.provider
      : 'free';
    const incomingKey = typeof opts?.apiKey === 'string' ? opts.apiKey.trim() : '';

    if (opts?.clearKey) {
      if (provider !== 'free') {
        delete nextKeys[provider];
      } else if (doc.provider !== 'free') {
        delete nextKeys[doc.provider];
      } else {
        for (const p of PAID_SEARCH_PROVIDERS) {
          delete nextKeys[p];
        }
      }
    } else if (provider !== 'free') {
      if (incomingKey) {
        nextKeys[provider] = incomingKey;
      }
      const effectiveKey = nextKeys[provider] || envMap[provider]?.key || '';
      if (!effectiveKey) {
        return {
          success: false,
          status: getWebSearchConfigStatus(),
          error: '请输入对应搜索引擎的 API Key，或选择「免费免配置」模式',
        };
      }
    }

    const finalProvider: WebSearchProvider =
      opts?.clearKey && provider !== 'free' && !nextKeys[provider] && !envMap[provider]?.key
        ? 'free'
        : provider;

    writeTextFileAtomic(
      configPath,
      JSON.stringify({ provider: finalProvider, apiKeys: nextKeys }, null, 2) + '\n'
    );
    return { success: true, status: getWebSearchConfigStatus() };
  } catch (err) {
    return {
      success: false,
      status: getWebSearchConfigStatus(),
      error: err instanceof Error ? err.message : '保存联网搜索配置失败',
    };
  }
}

// ============================================================
// Windows 外部开发工具一键接力（VS Code / Terminal / Explorer）
// ============================================================
function findVsCodeExecutable(): string | null {
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const candidates = [
    localAppData ? path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
    path.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
    'D:\\Microsoft VS Code\\Code.exe',
    localAppData
      ? path.join(localAppData, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe')
      : '',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }

  // 从 PATH 查找：若命中 <vscodeRoot>\bin\code.cmd，优先向上定位真实 GUI Code.exe（彻底规避 .cmd + shell:true 注入与空格问题）
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  let cmdFallback: string | null = null;
  for (const d of pathDirs) {
    const directExe = path.join(d, 'Code.exe');
    if (fs.existsSync(directExe)) return directExe;
    const siblingCodeExe = path.join(d, 'code.exe');
    if (fs.existsSync(siblingCodeExe)) return siblingCodeExe;

    const codeCmd = path.join(d, 'code.cmd');
    if (fs.existsSync(codeCmd)) {
      const parentExe = path.resolve(d, '..', 'Code.exe');
      if (fs.existsSync(parentExe)) return parentExe;
      const parentInsidersExe = path.resolve(d, '..', 'Code - Insiders.exe');
      if (fs.existsSync(parentInsidersExe)) return parentInsidersExe;
      if (!cmdFallback) cmdFallback = codeCmd;
    }
  }
  return cmdFallback;
}

function findWindowsTerminalExecutable(): string | null {
  const localAppData = process.env.LOCALAPPDATA || '';
  const wtAlias = path.join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe');
  if (fs.existsSync(wtAlias)) return wtAlias;
  return null;
}

export async function openInExternalTool(
  targetPath: string,
  tool: 'vscode' | 'terminal' | 'explorer'
): Promise<{ success: boolean; error?: string }> {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return { success: false, error: '目标目录或文件不存在' };
  }

  const stat = fs.statSync(targetPath);
  const dirPath = stat.isDirectory() ? targetPath : path.dirname(targetPath);

  if (tool === 'explorer') {
    if (stat.isDirectory()) {
      const err = await shell.openPath(dirPath);
      return err ? { success: false, error: err } : { success: true };
    }
    shell.showItemInFolder(targetPath);
    return { success: true };
  }

  if (tool === 'vscode') {
    const codeBin = findVsCodeExecutable();
    if (!codeBin) {
      return { success: false, error: '未在本机检测到 VS Code，请确认已安装或已加入 PATH' };
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const isCmdWrapper = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(codeBin);
        const child = isCmdWrapper
          ? spawn(
              process.env.ComSpec || 'cmd.exe',
              [
                '/d',
                '/s',
                '/c',
                `""${codeBin.replace(/"/g, '').replace(/%/g, '%%')}" "${targetPath.replace(/"/g, '').replace(/%/g, '%%')}""`,
              ],
              {
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                shell: false,
                windowsVerbatimArguments: true,
              }
            )
          : spawn(codeBin, [targetPath], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
              shell: false,
            });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : '启动 VS Code 失败',
      };
    }
  }

  // terminal：优先 Windows Terminal (wt.exe)，回退直接拉起 PowerShell（-EncodedCommand 彻底规避 &/%/^ 等特殊路径注入）
  const wtBin = findWindowsTerminalExecutable();
  if (wtBin) {
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(wtBin, ['-d', dirPath], {
          detached: true,
          stdio: 'ignore',
        });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      return { success: true };
    } catch {
      // 回退 PowerShell
    }
  }

  try {
    const psCmd = `Set-Location -LiteralPath '${dirPath.replace(/'/g, "''")}'`;
    const encoded = Buffer.from(psCmd, 'utf16le').toString('base64');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'cmd.exe',
        ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-EncodedCommand', encoded],
        {
          cwd: dirPath,
          detached: true,
          stdio: 'ignore',
        }
      );
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '打开外部终端失败',
    };
  }
}
