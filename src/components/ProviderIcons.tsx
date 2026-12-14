/**
 * ============================================================
 * 【模块说明】Pi 原生模型提供商高辨识度矢量品牌图标库（ProviderIcons）
 * 【设计美学】
 *   参考 Linear / Raycast / Cursor Settings 的桌面级精致圆角徽章规范：
 *   - 统一 32×32 视口（viewBox="0 0 32 32"）与 8px 圆角（rx="8"）
 *   - 细腻的 1px 内描边高光，保证在纯白与浅灰卡片背景上边缘都干净锐利
 *   - 使用 React useId() 生成唯一 SVG 渐变 ID，避免多卡片同屏渲染时渐变冲突
 *   - 仅接收 `providerId: string` 零强耦合输入，对未知或自定义端点提供优雅兜底徽章
 * ============================================================
 */
import React, { useId } from 'react';

export interface ProviderIconProps {
  /** Pi 原生提供商 ID（如 anthropic / openai-codex / google-ai-ultra / ollama 等） */
  providerId: string;
  /** 可选自定义尺寸或附加样式，默认 w-8 h-8（32×32px） */
  className?: string;
}

/**
 * 渲染指定提供商的 32×32 圆角矢量品牌徽章
 */
export const ProviderIcon: React.FC<ProviderIconProps> = ({
  providerId,
  className = 'w-8 h-8',
}) => {
  // 生成组件实例级唯一 ID 前缀，防止同屏多个 SVG linearGradient ID 互相覆盖
  const uid = useId().replace(/:/g, '');
  const id = (providerId || '').trim().toLowerCase();
  const baseClass = `shrink-0 select-none ${className}`;

  // 1. Anthropic（暖陶土底 + 极简平行几何 AI 标识）
  if (id === 'anthropic') {
    const gradId = `ant-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#DA7756" />
            <stop offset="100%" stopColor="#BE5B38" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        {/* 左侧极简 A 字结构 + 右侧平行斜线 */}
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M11.3 9.5L6.7 22.5H9.1L10.1 19.6H14.7L15.7 22.5H18.1L13.5 9.5H11.3ZM10.8 17.5L12.4 12.6L14.0 17.5H10.8Z"
          fill="#FFFFFF"
        />
        <path d="M18.0 9.5L22.6 22.5H25.0L20.4 9.5H18.0Z" fill="#FFFFFF" fillOpacity="0.92" />
      </svg>
    );
  }

  // 2. OpenAI & OpenAI Codex（墨绿 / 曜石黑底 + 6 瓣几何螺旋花结）
  if (id === 'openai' || id === 'openai-codex') {
    const isCodex = id === 'openai-codex';
    const gradId = `oai-${uid}`;
    const angles = [0, 60, 120, 180, 240, 300];
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={isCodex ? '#16191E' : '#10A37F'} />
            <stop offset="100%" stopColor={isCodex ? '#262B33' : '#0B7A5E'} />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.16" />
        <g transform="translate(16 16)">
          {angles.map((deg, idx) => (
            <path
              key={deg}
              transform={`rotate(${deg})`}
              d="M -2.05 -1.18 L -2.05 -5.35 A 2.95 2.95 0 1 1 3.62 -4.45"
              stroke={isCodex && idx % 2 === 1 ? '#34D399' : '#FFFFFF'}
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </g>
      </svg>
    );
  }

  // 3. Google Gemini & Google AI Ultra（蓝紫星钻 Gemini 四角星）
  if (id === 'google' || id === 'google-ai-ultra' || id.startsWith('google-')) {
    const isUltra = id.includes('ultra');
    const bgGrad = `gg-bg-${uid}`;
    const starGrad = `gg-star-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={bgGrad} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={isUltra ? '#15182E' : '#3B82F6'} />
            <stop offset="100%" stopColor={isUltra ? '#2A1F54' : '#7C3AED'} />
          </linearGradient>
          <linearGradient id={starGrad} x1="6" y1="6" x2="26" y2="26" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#60A5FA" />
            <stop offset="52%" stopColor="#A78BFA" />
            <stop offset="100%" stopColor="#F472B6" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${bgGrad})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        {isUltra ? (
          <>
            {/* Ultra 主星钻 + 右上伴星 */}
            <path
              d="M14.8 7.2C15.1 12.5 18.3 15.7 23.6 16.0C18.3 16.3 15.1 19.5 14.8 24.8C14.5 19.5 11.3 16.3 6.0 16.0C11.3 15.7 14.5 12.5 14.8 7.2Z"
              fill={`url(#${starGrad})`}
            />
            <path
              d="M23.2 6.4C23.3 8.2 24.3 9.2 26.1 9.3C24.3 9.4 23.3 10.4 23.2 12.2C23.1 10.4 22.1 9.4 20.3 9.3C22.1 9.2 23.1 8.2 23.2 6.4Z"
              fill="#FDE68A"
            />
          </>
        ) : (
          <path
            d="M16 6.4C16.35 12.2 19.8 15.65 25.6 16C19.8 16.35 16.35 19.8 16 25.6C15.65 19.8 12.2 16.35 6.4 16C12.2 15.65 15.65 12.2 16 6.4Z"
            fill="#FFFFFF"
          />
        )}
      </svg>
    );
  }

  // 4. Antigravity（深空紫蓝到靛青渐变底 + 精致轨道环与四角星徽标）
  if (id === 'antigravity') {
    const bgGrad = `agy-bg-${uid}`;
    const starGrad = `agy-star-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={bgGrad} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1E1B4B" />
            <stop offset="52%" stopColor="#312E81" />
            <stop offset="100%" stopColor="#4338CA" />
          </linearGradient>
          <linearGradient id={starGrad} x1="9" y1="8" x2="23" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#EEF2FF" />
            <stop offset="55%" stopColor="#C7D2FE" />
            <stop offset="100%" stopColor="#818CF8" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${bgGrad})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        {/* 倾斜轨道环与柔光伴轨 */}
        <ellipse
          cx="16"
          cy="16"
          rx="10.4"
          ry="4.1"
          transform="rotate(-28 16 16)"
          stroke="#A5B4FC"
          strokeOpacity="0.6"
          strokeWidth="1.25"
        />
        <ellipse
          cx="16"
          cy="16"
          rx="10.4"
          ry="4.1"
          transform="rotate(52 16 16)"
          stroke="#C7D2FE"
          strokeOpacity="0.26"
          strokeWidth="0.95"
        />
        {/* 中心四角星徽标 */}
        <path
          d="M16 8.6C16.3 12.8 18.7 15.2 22.9 15.9C18.7 16.6 16.3 19 16 23.2C15.7 19 13.3 16.6 9.1 15.9C13.3 15.2 15.7 12.8 16 8.6Z"
          fill={`url(#${starGrad})`}
        />
        {/* 右上伴星与轨道节点 */}
        <path
          d="M23.4 7.2C23.5 8.8 24.4 9.7 26 9.8C24.4 9.9 23.5 10.8 23.4 12.4C23.3 10.8 22.4 9.9 20.8 9.8C22.4 9.7 23.3 8.8 23.4 7.2Z"
          fill="#FDE68A"
        />
        <circle cx="6.4" cy="20.6" r="1.35" fill="#A5B4FC" />
      </svg>
    );
  }

  // 5. DeepSeek（深海蓝底 + 极简流线鲸鱼与海浪几何）
  if (id === 'deepseek') {
    const gradId = `ds-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="100%" stopColor="#17337A" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        {/* 流线鲸鱼轮廓 */}
        <path
          d="M9.6 16.8C9.6 12.5 13.2 9.6 18.0 9.6C21.3 9.6 23.8 11.4 24.8 13.9C22.9 14.2 21.5 15.4 20.8 17.0C19.2 19.5 16.2 20.8 12.8 20.3C10.8 20.0 9.6 18.6 9.6 16.8Z"
          fill="#FFFFFF"
        />
        {/* 尾鳍 */}
        <path d="M10.3 17.8L6.2 15.0L7.3 18.6L6.0 21.2L10.7 19.4Z" fill="#93C5FD" />
        {/* 鲸眼与底部柔波 */}
        <circle cx="19.6" cy="13.2" r="1.05" fill="#1D4ED8" />
        <path
          d="M11.2 23.2C14.2 21.8 18.4 21.8 22.6 23.2"
          stroke="#93C5FD"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // 5. GitHub Copilot（深灰黑底 + 极简飞行护目镜几何）
  if (id === 'github-copilot') {
    const gradId = `ghcp-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#24292F" />
            <stop offset="100%" stopColor="#121519" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.16" />
        {/* 顶部飞行帽轮廓 */}
        <path
          d="M9.8 11.8C10.8 9.0 13.1 7.6 16 7.6C18.9 7.6 21.2 9.0 22.2 11.8"
          stroke="#9CA3AF"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        {/* 护目镜外框 */}
        <rect
          x="6.6"
          y="11.8"
          width="18.8"
          height="9.4"
          rx="4.7"
          fill="#181C20"
          stroke="#F0F6FC"
          strokeWidth="1.75"
        />
        {/* 双镜片 */}
        <rect x="9.6" y="14.2" width="4.8" height="4.6" rx="2.1" fill="#7DD3FC" />
        <rect x="17.6" y="14.2" width="4.8" height="4.6" rx="2.1" fill="#7DD3FC" />
      </svg>
    );
  }

  // 6. Kimi Coding & Moonshot（深空蓝黑底 + 新月月牙几何）
  if (id === 'kimi-coding' || id === 'moonshot' || id.startsWith('moonshot') || id.startsWith('kimi')) {
    const isKimiCode = id.includes('coding') || id.startsWith('kimi');
    const gradId = `moon-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0F172A" />
            <stop offset="100%" stopColor={isKimiCode ? '#1E1B4B' : '#1E293B'} />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.16" />
        {/* 银白弯月 */}
        <path
          d={
            isKimiCode
              ? 'M16.4 8.8A7.2 7.2 0 1 0 20.0 21.4A5.8 5.8 0 1 1 16.4 8.8Z'
              : 'M18.2 8.5A7.6 7.6 0 1 0 22.8 19.9A6.1 6.1 0 1 1 18.2 8.5Z'
          }
          fill="#F8FAFC"
        />
        {isKimiCode ? (
          /* Kimi Code 右侧青色代码光标 */
          <path
            d="M18.6 13.0L21.4 15.6L18.6 18.2M21.8 19.2H24.6"
            stroke="#38BDF8"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <circle cx="21.4" cy="11.6" r="1.55" fill="#60A5FA" />
        )}
      </svg>
    );
  }

  // 7. OpenRouter（靛蓝底 + 双路分流路由箭头）
  if (id === 'openrouter') {
    const gradId = `or-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4F46E5" />
            <stop offset="100%" stopColor="#312E81" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        <path
          d="M7.4 16H12.8C14.8 16 15.9 14.9 17.2 13.0L18.8 10.8H23.8M21.4 8.6L24.2 10.8L21.4 13.0"
          stroke="#FFFFFF"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M12.8 16C14.8 16 15.9 17.1 17.2 19.0L18.8 21.2H23.8M21.4 19.0L24.2 21.2L21.4 23.4"
          stroke="#A5B4FC"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // 8. 智谱 GLM Coding Plan（智谱蓝底 + 现代折带 Z 几何）
  if (id === 'zai-coding-cn' || id === 'zai' || id.startsWith('zai-')) {
    const gradId = `zai-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="100%" stopColor="#1E3A8A" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        <path
          d="M9.6 10.2H22.4L10.2 21.8H22.4"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="9.6" cy="15.8" r="1.45" fill="#93C5FD" />
        <circle cx="22.4" cy="16.2" r="1.45" fill="#93C5FD" />
      </svg>
    );
  }

  // 9. 通义千问 Qwen Token Plan（千问紫蓝渐变 + 星核与倾斜星环）
  if (id === 'qwen-token-plan-individual-cn' || id.startsWith('qwen')) {
    const gradId = `qwen-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366F1" />
            <stop offset="100%" stopColor="#6D28D9" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.18" />
        {/* 倾斜椭圆星环 */}
        <ellipse
          cx="16"
          cy="16"
          rx="9.8"
          ry="4.1"
          transform="rotate(-26 16 16)"
          stroke="#DDD6FE"
          strokeWidth="1.6"
        />
        {/* 中心星芒核 */}
        <path
          d="M16 9.8C16.25 13.7 18.3 15.75 22.2 16C18.3 16.25 16.25 18.3 16 22.2C15.75 18.3 13.7 16.25 9.8 16C13.7 15.75 15.75 13.7 16 9.8Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // 10. MiniMax（珊瑚橙渐变 + 律动 M 声波几何柱）
  if (id === 'minimax-cn' || id.startsWith('minimax')) {
    const gradId = `mm-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FF6B4A" />
            <stop offset="100%" stopColor="#EA580C" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.2" />
        {/* 5 根圆角律动柱组成 M 波形 */}
        <rect x="7.4" y="12.0" width="2.4" height="9.0" rx="1.2" fill="#FFFFFF" fillOpacity="0.88" />
        <rect x="11.1" y="9.2" width="2.4" height="13.6" rx="1.2" fill="#FFFFFF" />
        <rect x="14.8" y="11.6" width="2.4" height="10.2" rx="1.2" fill="#FFFFFF" fillOpacity="0.95" />
        <rect x="18.5" y="9.2" width="2.4" height="13.6" rx="1.2" fill="#FFFFFF" />
        <rect x="22.2" y="12.0" width="2.4" height="9.0" rx="1.2" fill="#FFFFFF" fillOpacity="0.88" />
      </svg>
    );
  }

  // 11. xAI / Grok（纯黑底 + 锐利双斜切 X 几何）
  if (id === 'xai') {
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="#0B0B0E" />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.16" />
        <path d="M8.6 8.8H12.2L23.4 23.2H19.8L8.6 8.8Z" fill="#FFFFFF" />
        <path
          d="M22.4 8.8L9.6 23.2"
          stroke="#FFFFFF"
          strokeWidth="2.05"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // 12. Groq（闪电橙极速徽章）
  if (id === 'groq') {
    const gradId = `groq-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F5531E" />
            <stop offset="100%" stopColor="#D83B0D" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.2" />
        <path
          d="M17.8 7.6L10.4 17.0H15.6L14.2 24.4L21.6 15.0H16.4L17.8 7.6Z"
          fill="#FFFFFF"
          stroke="#FFFFFF"
          strokeWidth="0.6"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // 13. Mistral AI（暖金渐变 + 阶梯像素风 M）
  if (id === 'mistral') {
    const gradId = `mst-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.22" />
        {/* 5 列阶梯像素块拼成经典 M */}
        <rect x="7.5" y="9.5" width="3.0" height="13.0" rx="0.6" fill="#FFFFFF" />
        <rect x="11.0" y="12.5" width="3.0" height="4.0" rx="0.6" fill="#FEF3C7" />
        <rect x="14.5" y="15.5" width="3.0" height="4.2" rx="0.6" fill="#FFFFFF" />
        <rect x="18.0" y="12.5" width="3.0" height="4.0" rx="0.6" fill="#FEF3C7" />
        <rect x="21.5" y="9.5" width="3.0" height="13.0" rx="0.6" fill="#FFFFFF" />
      </svg>
    );
  }

  // 14. Earendil Radius（Pi 官方墨黑底 + 同心精密圆弧网关标）
  if (id === 'radius') {
    const gradId = `rad-${uid}`;
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1F2328" />
            <stop offset="100%" stopColor="#2F353D" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="white" strokeOpacity="0.16" />
        <circle cx="10.2" cy="21.8" r="2.0" fill="#FBBF24" />
        <path
          d="M10.2 16.0A5.8 5.8 0 0 1 16.0 21.8"
          stroke="#FFFFFF"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M10.2 11.4A10.4 10.4 0 0 1 20.6 21.8"
          stroke="#FFFFFF"
          strokeOpacity="0.82"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M10.2 7.2A14.6 14.6 0 0 1 24.8 21.8"
          stroke="#FFFFFF"
          strokeOpacity="0.45"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // 15. Ollama / 本地推理端点（清爽浅灰石底 + 细腻黑框极简本地羊驼徽章）
  if (id === 'ollama' || id === 'local') {
    return (
      <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="#F4F4F1" />
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="#D6D6D1" />
        {/* 极简几何羊驼双耳轮廓 */}
        <path
          d="M11.4 12.6V8.9A1.5 1.5 0 0 1 14.4 8.9V11.6H17.6V8.9A1.5 1.5 0 0 1 20.6 8.9V12.6A5.2 5.2 0 0 1 21.6 15.7V19.4A3.4 3.4 0 0 1 18.2 22.8H13.8A3.4 3.4 0 0 1 10.4 19.4V15.7A5.2 5.2 0 0 1 11.4 12.6Z"
          fill="#FFFFFF"
          stroke="#1F2328"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <circle cx="13.8" cy="16.2" r="1.15" fill="#1F2328" />
        <circle cx="18.2" cy="16.2" r="1.15" fill="#1F2328" />
        <path
          d="M14.8 18.9Q16 19.9 17.2 18.9"
          stroke="#1F2328"
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // 16. 优雅默认兜底徽章（适用于任何未来新增或自定义 OpenAI 兼容提供商）
  return (
    <svg viewBox="0 0 32 32" fill="none" className={baseClass} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#F3F3F0" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="#DCDCD7" />
      <path
        d="M16 7.8L23.2 11.9V20.1L16 24.2L8.8 20.1V11.9L16 7.8Z"
        fill="#FFFFFF"
        stroke="#4B5563"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M16 7.8V16M16 16L23.2 11.9M16 16L8.8 11.9M16 16V24.2"
        stroke="#6B7280"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
