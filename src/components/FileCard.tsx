/**
 * ============================================================
 * 【模块说明】可点击预览的精致文件卡片组件（src/components/FileCard.tsx）
 * 【用途】
 *   统一用于对话中展示用户附件文件、AI 回复引用或读写修改过的文件：
 *   - 按扩展名自动匹配克制柔和的文件类型图标与色标；
 *   - 单击卡片直接在主界面右侧打开「文件预览抽屉」；
 *   - 附带 data-file-path 属性，支持右键菜单快捷预览、定位文件夹或复制路径。
 * ============================================================
 */
import React from 'react';
import {
  Eye,
  File,
  FileCode2,
  FileImage,
  FileJson2,
  FileSpreadsheet,
  FileText,
  Globe,
  Presentation,
} from 'lucide-react';

export interface FileCardProps {
  /** 文件路径（支持相对路径、绝对路径或 file:/// URI） */
  filePath: string;
  /** 可选自定义展示标题（默认提取文件名） */
  label?: string;
  /** 可选状态徽章（如 已修改 / 已写入 / 已读取 / 附件） */
  badge?: string;
  /** 点击卡片打开右侧文件预览 */
  onPreview: (filePath: string) => void;
  /** 紧凑模式（适合气泡内多附件排列） */
  compact?: boolean;
}

/** 从路径或 file:/// URI 提取文件名与简短展示路径 */
export function extractFileDisplay(rawPath: string): {
  name: string;
  ext: string;
  shortPath: string;
} {
  let cleaned = (rawPath || '').trim();
  // 去掉 #L 行号锚点用于显示文件名
  const hashIdx = cleaned.indexOf('#');
  const hashSuffix = hashIdx >= 0 ? cleaned.slice(hashIdx) : '';
  if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);

  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/\/?/i, '');
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // 忽略
    }
  }

  const slashNorm = cleaned.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = slashNorm.split('/').filter(Boolean);
  const name = parts[parts.length - 1] || cleaned || '未命名文件';
  const dotIdx = name.lastIndexOf('.');
  const ext = dotIdx > 0 ? name.slice(dotIdx).toLowerCase() : '';

  const shortPath =
    parts.length > 3
      ? `…/${parts.slice(-3).join('/')}${hashSuffix}`
      : `${slashNorm}${hashSuffix}`;
  return { name, ext, shortPath };
}

/** 按文件扩展名返回图标与极简色系 */
export function getFileVisualMeta(ext: string): {
  icon: React.ReactNode;
  bgClass: string;
} {
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp'].includes(ext)) {
    return {
      icon: <FileImage className="w-3.5 h-3.5 text-rose-600" />,
      bgClass: 'bg-rose-50 border-rose-200/70',
    };
  }
  if (['.json', '.jsonl', '.yaml', '.yml', '.toml'].includes(ext)) {
    return {
      icon: <FileJson2 className="w-3.5 h-3.5 text-emerald-600" />,
      bgClass: 'bg-emerald-50 border-emerald-200/70',
    };
  }
  if (['.html', '.htm'].includes(ext)) {
    return {
      icon: <Globe className="w-3.5 h-3.5 text-orange-600" />,
      bgClass: 'bg-orange-50 border-orange-200/70',
    };
  }
  if (['.docx', '.doc', '.wps'].includes(ext)) {
    return {
      icon: <FileText className="w-3.5 h-3.5 text-blue-600" />,
      bgClass: 'bg-blue-50 border-blue-200/70',
    };
  }
  if (['.csv', '.tsv', '.xlsx', '.xls', '.et'].includes(ext)) {
    return {
      icon: <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />,
      bgClass: 'bg-emerald-50 border-emerald-200/70',
    };
  }
  if (['.pptx', '.ppt', '.dps'].includes(ext)) {
    return {
      icon: <Presentation className="w-3.5 h-3.5 text-orange-600" />,
      bgClass: 'bg-orange-50 border-orange-200/70',
    };
  }
  if (['.md', '.markdown', '.mdx', '.txt', '.log', '.pdf'].includes(ext)) {
    return {
      icon: <FileText className="w-3.5 h-3.5 text-violet-600" />,
      bgClass: 'bg-violet-50 border-violet-200/70',
    };
  }
  if (
    [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.py',
      '.go',
      '.rs',
      '.java',
      '.c',
      '.cpp',
      '.cs',
      '.css',
      '.scss',
      '.sql',
      '.sh',
      '.ps1',
      '.bat',
      '.vue',
    ].includes(ext)
  ) {
    return {
      icon: <FileCode2 className="w-3.5 h-3.5 text-blue-600" />,
      bgClass: 'bg-blue-50 border-blue-200/70',
    };
  }
  return {
    icon: <File className="w-3.5 h-3.5 text-zinc-500" />,
    bgClass: 'bg-zinc-100 border-zinc-200/70',
  };
}

export const FileCard: React.FC<FileCardProps> = ({
  filePath,
  label,
  badge,
  onPreview,
  compact = false,
}) => {
  const { name, ext, shortPath } = extractFileDisplay(filePath);
  const visual = getFileVisualMeta(ext);
  const titleText = label && label.trim() ? label.trim() : name;

  const badgeTone =
    badge === '已写入' || badge === '新建'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
      : badge === '已修改'
        ? 'bg-amber-50 text-amber-800 border-amber-200/80'
        : 'bg-zinc-100 text-zinc-600 border-zinc-200/70';

  return (
    <button
      type="button"
      data-file-path={filePath}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onPreview(filePath);
      }}
      title={`点击在右侧预览文件\n${filePath}`}
      className={`group/fc text-left inline-flex items-center gap-2.5 rounded-xl border border-[#ECECEE] bg-white hover:border-zinc-300 hover:shadow-[0_2px_8px_rgba(0,0,0,0.04)] transition-all cursor-pointer max-w-full ${
        compact ? 'px-2.5 py-1.5 min-w-[160px] max-w-[260px]' : 'px-3 py-2 min-w-[196px] max-w-[290px]'
      }`}
    >
      <div
        className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${visual.bgClass}`}
      >
        {visual.icon}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[12px] font-medium text-zinc-900 truncate">{titleText}</span>
          {badge && (
            <span
              className={`px-1.5 py-[1px] rounded border text-[9.5px] font-medium shrink-0 ${badgeTone}`}
            >
              {badge}
            </span>
          )}
        </div>
        <div className="text-[10.5px] font-mono text-zinc-400 truncate mt-0.5">{shortPath}</div>
      </div>

      <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-400 group-hover/fc:text-zinc-800 transition-colors shrink-0">
        <Eye className="w-3.5 h-3.5" />
      </span>
    </button>
  );
};
