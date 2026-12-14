/**
 * ============================================================
 * 【模块说明】按需懒加载 KaTeX 数学公式渲染组件（src/components/MathRenderer.tsx）
 * 【核心特性】
 *   1. 动态 `import('katex')` + `import('katex/dist/katex.min.css')` 独立异步分包，
 *      首屏零体积损耗，仅当对话出现数学公式（$...$ / $$...$$ / \(...\) / \[...\]）时按需加载；
 *   2. 严格安全配置（trust: false、throwOnError: false、maxExpand: 300）杜绝 XSS 与死循环；
 *   3. 块级公式居中留白、支持横向滚动与悬停一键复制 LaTeX 源码；行内公式与中英文基线自然对齐。
 * ============================================================
 */
import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

type KatexApi = {
  renderToString: (tex: string, options?: Record<string, unknown>) => string;
};

let katexLoaderPromise: Promise<KatexApi> | null = null;
let cachedKatex: KatexApi | null = null;

function loadKatex(): Promise<KatexApi> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!katexLoaderPromise) {
    katexLoaderPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      cachedKatex = mod.default;
      return cachedKatex;
    });
  }
  return katexLoaderPromise;
}

function renderTexSafe(katex: KatexApi, expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 300,
      maxSize: 50,
    });
  } catch {
    return '';
  }
}

export const InlineMath: React.FC<{ expr: string }> = ({ expr }) => {
  const [html, setHtml] = useState<string>(() =>
    cachedKatex ? renderTexSafe(cachedKatex, expr, false) : ''
  );

  useEffect(() => {
    let cancelled = false;
    if (cachedKatex) {
      setHtml(renderTexSafe(cachedKatex, expr, false));
      return;
    }
    void loadKatex()
      .then((k) => {
        if (!cancelled) setHtml(renderTexSafe(k, expr, false));
      })
      .catch(() => {
        // 降级展示源码
      });
    return () => {
      cancelled = true;
    };
  }, [expr]);

  if (!html) {
    return (
      <code className="px-1 py-[0.5px] rounded bg-[#F1F2F4]/90 text-[0.88em] font-mono text-zinc-700">
        {expr}
      </code>
    );
  }

  return (
    <span
      data-katex-inline="true"
      className="mx-0.5 align-baseline [&_.katex]:text-[1em]"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

export const MathBlock: React.FC<{ expr: string }> = ({ expr }) => {
  const [html, setHtml] = useState<string>(() =>
    cachedKatex ? renderTexSafe(cachedKatex, expr, true) : ''
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (cachedKatex) {
      setHtml(renderTexSafe(cachedKatex, expr, true));
      return;
    }
    void loadKatex()
      .then((k) => {
        if (!cancelled) setHtml(renderTexSafe(k, expr, true));
      })
      .catch(() => {
        // 降级展示源码
      });
    return () => {
      cancelled = true;
    };
  }, [expr]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(expr.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略
    }
  };

  return (
    <div
      data-katex-block="true"
      className="group relative my-3.5 rounded-xl bg-[#FAFAFB] border border-zinc-200/65 px-4 py-3 overflow-x-auto"
    >
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/90 border border-zinc-200/80 text-[10.5px] text-zinc-500 hover:text-zinc-900 transition-opacity cursor-pointer"
        title="复制 LaTeX 公式源码"
      >
        {copied ? (
          <>
            <Check className="w-3 h-3 text-emerald-600" />
            <span className="text-emerald-700">已复制</span>
          </>
        ) : (
          <>
            <Copy className="w-3 h-3" />
            <span>LaTeX</span>
          </>
        )}
      </button>
      {html ? (
        <div
          className="text-center [&_.katex-display]:my-0 [&_.katex]:text-[1.06em]"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="text-center font-mono text-[12.5px] text-zinc-700 whitespace-pre-wrap">
          {expr.trim()}
        </pre>
      )}
    </div>
  );
};
