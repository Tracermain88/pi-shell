/**
 * ============================================================
 * 【模块说明】Pi 原生 Prompt 模板库（prompts/*.md）与外部工具一键接力（electron/promptTemplatesAndApps.ts）
 * 【核心职责】
 *   1. 管理 PI_CODING_AGENT_DIR/prompts/*.md 原生斜杠指令模板（写入即可在输入框输入 `/模板名` 原生触发）；
 *   2. Windows 外部开发工具接力：一键在 VS Code / Windows Terminal / 资源管理器中打开工作区或文件。
 * ============================================================
 */
import { spawn } from 'child_process';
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

/** 从 Markdown 正文首行提取简短描述（跳过 YAML frontmatter） */
function extractPromptDescription(content: string): string {
  const cleaned = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  const firstLine = cleaned.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  return firstLine.replace(/^#+\s*/, '').trim().slice(0, 80);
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
  if (!cleanName) {
    return { success: false, error: '请输入合法的模板名称（如 review、explain）' };
  }
  const dir = getPromptsDir();
  const fileName = `${cleanName}.md`;
  const filePath = path.join(dir, fileName);

  try {
    const prevBase = previousFileName ? path.basename(previousFileName) : '';
    const oldPath = prevBase ? path.join(dir, prevBase) : '';
    const isCaseOnlyRename =
      Boolean(prevBase) &&
      prevBase !== fileName &&
      process.platform === 'win32' &&
      prevBase.toLowerCase() === fileName.toLowerCase();

    if (isCaseOnlyRename && fs.existsSync(oldPath)) {
      // Windows NTFS 大小写不敏感：先 rename 再写入，绝不 unlink 同文件！
      fs.renameSync(oldPath, filePath);
    }

    fs.writeFileSync(filePath, content, 'utf8');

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

export interface WebSearchConfigStatus {
  provider: 'free' | 'bocha' | 'tavily' | 'brave';
  configured: boolean;
  maskedKey: string;
  configPath: string;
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

/** 读取联网搜索配置状态（脱敏返回，绝不向前端暴露明文 API Key） */
export function getWebSearchConfigStatus(): WebSearchConfigStatus {
  const configPath = getWebSearchConfigPath();
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        provider?: string;
        apiKey?: string;
      };
      const provider =
        parsed.provider === 'bocha' || parsed.provider === 'tavily' || parsed.provider === 'brave'
          ? parsed.provider
          : 'free';
      const key = String(parsed.apiKey || '').trim();
      return {
        provider,
        configured: provider === 'free' || Boolean(key),
        maskedKey: maskKeySafe(key),
        configPath,
      };
    } catch {
      // 忽略损坏配置
    }
  }
  return {
    provider: 'free',
    configured: true,
    maskedKey: '',
    configPath,
  };
}

/** 保存联网搜索服务商与可选 API Key（留空 key 切换回免配免费源或保留已存 Key） */
export function saveWebSearchConfig(opts: {
  provider: 'free' | 'bocha' | 'tavily' | 'brave';
  apiKey?: string;
  clearKey?: boolean;
}): { success: boolean; status: WebSearchConfigStatus; error?: string } {
  const configPath = getWebSearchConfigPath();
  try {
    let existingKey = '';
    if (fs.existsSync(configPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { apiKey?: string };
        existingKey = String(prev.apiKey || '').trim();
      } catch {
        existingKey = '';
      }
    }

    const provider =
      opts.provider === 'bocha' || opts.provider === 'tavily' || opts.provider === 'brave'
        ? opts.provider
        : 'free';
    const nextKey = opts.clearKey
      ? ''
      : typeof opts.apiKey === 'string' && opts.apiKey.trim()
        ? opts.apiKey.trim()
        : provider === 'free'
          ? ''
          : existingKey;

    if (provider !== 'free' && !nextKey) {
      return {
        success: false,
        status: getWebSearchConfigStatus(),
        error: '请输入对应搜索引擎的 API Key，或选择「免费免配置」模式',
      };
    }

    fs.writeFileSync(
      configPath,
      JSON.stringify({ provider, apiKey: nextKey }, null, 2) + '\n',
      'utf8'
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
    path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    path.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
    'D:\\Microsoft VS Code\\Code.exe',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }

  // 从 PATH 查找 code.cmd / code.exe
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of pathDirs) {
    for (const bin of ['code.cmd', 'code.exe']) {
      const full = path.join(d, bin);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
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
        const child = spawn(codeBin, [targetPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          shell: codeBin.toLowerCase().endsWith('.cmd'),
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
