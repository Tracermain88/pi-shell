/**
 * ============================================================
 * 【模块说明】对话阅读字号与行高舒适度偏好（src/utils/proseDensity.ts）
 * 【核心作用】
 *   纯前端 CSS 变量控制（--pi-prose-size / --pi-prose-leading），
 *   零 Token 消耗、零重启实时生效，提供「紧凑 / 舒适 / 宽松」三档中文长阅读体验。
 * ============================================================
 */
export type ProseDensity = 'compact' | 'comfortable' | 'spacious';

export const PROSE_DENSITY_STORAGE_KEY = 'pi-shell-prose-density';

export const PROSE_DENSITY_PRESETS: Record<
  ProseDensity,
  { label: string; size: string; leading: string; hint: string }
> = {
  compact: {
    label: '紧凑',
    size: '14px',
    leading: '1.72',
    hint: '14px · 高信息密度，适合同屏看大段代码',
  },
  comfortable: {
    label: '舒适',
    size: '15px',
    leading: '1.78',
    hint: '15px · 中英文黄金阅读比例（推荐）',
  },
  spacious: {
    label: '宽松',
    size: '16px',
    leading: '1.86',
    hint: '16px · 大屏长文档与报告沉浸阅读',
  },
};

export function readStoredProseDensity(): ProseDensity {
  try {
    const raw = window.localStorage.getItem(PROSE_DENSITY_STORAGE_KEY);
    if (raw === 'compact' || raw === 'comfortable' || raw === 'spacious') {
      return raw;
    }
  } catch {
    // 忽略无痕或存储受限环境
  }
  return 'comfortable';
}

export function applyProseDensity(density: ProseDensity): void {
  const preset = PROSE_DENSITY_PRESETS[density] || PROSE_DENSITY_PRESETS.comfortable;
  try {
    document.documentElement.style.setProperty('--pi-prose-size', preset.size);
    document.documentElement.style.setProperty('--pi-prose-leading', preset.leading);
    window.localStorage.setItem(PROSE_DENSITY_STORAGE_KEY, density);
  } catch {
    // 忽略
  }
}

export function initProseDensity(): ProseDensity {
  const stored = readStoredProseDensity();
  applyProseDensity(stored);
  return stored;
}
