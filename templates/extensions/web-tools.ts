/**
 * ============================================================
 * 【模块说明】Pi 原生联网搜索与纯净网页抓取扩展（extensions/web-tools.ts）
 * 【对标能力】Antigravity `search_web` / Claude Code `WebSearch` & `WebFetch`
 * 【核心机制】
 *   1. `web_fetch`：完全免配置、0 元免费！本地抓取公开 http(s) 网页并剥离 script/style/广告/导航，
 *      转为清爽 Markdown 正文（完整保护代码块泛型/JSX 与 GFM 表格，上限 14,000 字，流式限 2MB 防爆内存）；
 *   2. `web_search`：双档智能路由——
 *      - 已配置专业 AI 搜索 Key（博查 Bocha / Tavily / Brave Search，存于 `<agent-dir>/pi-shell-web-search.json` 或环境变量）
 *        时，直连对应官方 API 获取高质摘要与结果；
 *      - 未配置 Key 或显式选为免费模式时自动走免配开放搜索源（Bing RSS / DuckDuckGo Lite），开箱即用；
 *      - 绝不绕过验证码或反爬，受限时诚实提示可在设置中填入免费博查/Tavily Key。
 * ============================================================
 */
import fs from "fs";
import os from "os";
import path from "path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type PaidSearchProvider = "bocha" | "tavily" | "brave";
type SearchProvider = "free" | PaidSearchProvider;

interface WebSearchConfig {
  provider?: SearchProvider;
  apiKey?: string;
  apiKeys?: Partial<Record<PaidSearchProvider, string>>;
}

interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

const MAX_FETCH_BYTES = 2 * 1024 * 1024; // 单次网页流式读取硬上限 2MB，杜绝大文件撑爆内存

/** 叠加工具取消信号与固定超时（解决 Pi 恒传非空 AbortSignal 导致 `signal ?? timeout` 超时失效的缺陷） */
export function combineTimeoutSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
}

function resolveAgentDir(): string {
  const fromEnv = (process.env.PI_CODING_AGENT_DIR || "").trim();
  if (fromEnv) return fromEnv;
  if (fs.existsSync("D:\\aiwork\\piwork\\pi-agent")) {
    return "D:\\aiwork\\piwork\\pi-agent";
  }
  return path.join(os.homedir(), ".pi", "agent");
}

export function loadWebSearchConfig(): { provider: SearchProvider; apiKey: string } {
  const cfgPath = path.join(resolveAgentDir(), "pi-shell-web-search.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const raw = fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, "").trim();
      const parsed = JSON.parse(raw) as WebSearchConfig;
      // 若用户在设置中心显式选择「免费免配置」，严格尊重用户选择，不再穿透环境变量
      if (parsed.provider === "free") {
        return { provider: "free", apiKey: "" };
      }
      if (parsed.provider === "bocha" || parsed.provider === "tavily" || parsed.provider === "brave") {
        const bucketKey = String(parsed.apiKeys?.[parsed.provider] ?? "").trim();
        const legacyKey = String(parsed.apiKey ?? "").trim();
        const key = bucketKey || legacyKey;
        if (key) {
          return { provider: parsed.provider, apiKey: key };
        }
      }
    } catch {
      // 忽略损坏配置，降级后续环境变量或免配源
    }
  }

  if (process.env.BOCHA_API_KEY?.trim()) {
    return { provider: "bocha", apiKey: process.env.BOCHA_API_KEY.trim() };
  }
  if (process.env.TAVILY_API_KEY?.trim()) {
    return { provider: "tavily", apiKey: process.env.TAVILY_API_KEY.trim() };
  }
  if (process.env.BRAVE_API_KEY?.trim()) {
    return { provider: "brave", apiKey: process.env.BRAVE_API_KEY.trim() };
  }
  return { provider: "free", apiKey: "" };
}

function safeCodePointToChar(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return "\uFFFD";
  }
  return String.fromCodePoint(cp);
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => safeCodePointToChar(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => safeCodePointToChar(parseInt(hex, 16)))
    .replace(/&amp;/gi, "&");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function resolveSafeHttpHref(rawHref: string, baseUrl?: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded || /^(?:javascript|data|vbscript|file):/i.test(decoded)) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(decoded, baseUrl) : new URL(decoded);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") {
      return resolved.href;
    }
  } catch {
    // 非法相对路径或无 baseUrl 时回退纯文本
  }
  return null;
}

/** 将 HTML <table> 转换为合法的 GFM Markdown 表格（保留行内代码占位符） */
function htmlTableToMarkdown(tableInnerHtml: string): string {
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const rows: string[][] = [];
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(tableInnerHtml)) !== null) {
    const cellRe = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
      const cellText = stripTags(cellMatch[1]).replace(/\|/g, "\\|");
      cells.push(cellText);
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) return "";
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (colCount === 0) return "";

  const formatRow = (r: string[]) => {
    const padded = Array.from({ length: colCount }, (_, idx) => r[idx] ?? "");
    return `| ${padded.join(" | ")} |`;
  };
  const headerLine = formatRow(rows[0]);
  const sepLine = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const bodyLines = rows.slice(1).map(formatRow);
  return `\n\n${[headerLine, sepLine, ...bodyLines].join("\n")}\n\n`;
}

/** 零依赖轻量 HTML → 纯净 Markdown 清洗器（占位符隔离保护代码块泛型/JSX 标签不被二次剥离） */
export function htmlToCleanMarkdown(rawHtml: string, baseUrl?: string): { title: string; markdown: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? stripTags(titleMatch[1]) : "";

  // 1. 优先提取唯一 <main> 正文；若无 <main> 且仅有单个 <article> 再聚焦 <article>，杜绝多 <article> 列表被首篇截断
  let body = rawHtml;
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(rawHtml);
  if (mainMatch && mainMatch[1].length > 300) {
    body = mainMatch[1];
  } else {
    const articleOpenCount = (rawHtml.match(/<article\b/gi) || []).length;
    const articleMatch =
      articleOpenCount === 1 ? /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(rawHtml) : null;
    if (articleMatch && articleMatch[1].length > 300) {
      body = articleMatch[1];
    } else {
      const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(rawHtml);
      if (bodyMatch) body = bodyMatch[1];
    }
  }

  // 2. 先剔除注释与非正文脚本/样式/导航标签
  body = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|canvas|iframe|nav|footer|aside|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  // 3. 将 <pre> 与 <code> 提前抽离为无尖括号占位符，彻底防止代码内的 <T> / <Component /> 被后续 stripTag 误删
  const codePlaceholders: string[] = [];
  const stashCode = (rendered: string): string => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(rendered);
    return `\u0000PICODE_${idx}_\u0000`;
  };

  body = body
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
      const withBreaks = inner.replace(/<br\s*\/?>/gi, "\n");
      const clean = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, "")).replace(/\r\n/g, "\n").trim();
      const fence = clean.includes("```") ? "````" : "```";
      return `\n\n${stashCode(`${fence}\n${clean}\n${fence}`)}\n\n`;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
      const clean = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (!clean) return "";
      const tick = clean.includes("`") ? "``" : "`";
      const pad = clean.startsWith("`") || clean.endsWith("`") ? " " : "";
      return stashCode(`${tick}${pad}${clean}${pad}${tick}`);
    });

  // 4. 结构化转换表格、标题、链接、列表与段落
  body = body
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, tableInner: string) => htmlTableToMarkdown(tableInner))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n---\n")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
      const hashes = "#".repeat(Math.min(6, Math.max(1, Number(lvl) || 2)));
      return `\n\n${hashes} ${stripTags(inner)}\n\n`;
    })
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
      const label = stripTags(inner);
      if (!label) return "";
      const resolvedHref = resolveSafeHttpHref(href, baseUrl);
      return resolvedHref ? `[${label}](${resolvedHref})` : label;
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => `\n- ${stripTags(inner)}`)
    .replace(/<\/(?:p|div|section|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  // 5. 解码普通文本实体后，无损回填 <pre> 与 <code> 代码块内容
  let cleaned = decodeHtmlEntities(body);
  cleaned = cleaned.replace(/\u0000PICODE_(\d+)_\u0000/g, (_m, idxStr) => {
    const idx = Number(idxStr);
    return codePlaceholders[idx] ?? "";
  });

  cleaned = cleaned
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, markdown: cleaned };
}

/** 拦截本机回环与链路本地元数据地址，防止 web_fetch 触碰本地回环控制桥 */
export function isBlockedLoopbackOrMetadataUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return true;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host === "0:0:0:0:0:0:0:1" ||
    host === "0:0:0:0:0:0:0:0" ||
    host.startsWith("127.") ||
    host.startsWith("::ffff:127.") ||
    host.startsWith("::ffff:7f") ||
    host === "169.254.169.254" ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  return false;
}

function isReadableTextContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0].trim().toLowerCase();
  if (!mime) return true;
  if (mime.startsWith("text/")) return true;
  if (
    mime === "application/xhtml+xml" ||
    mime === "application/json" ||
    mime.endsWith("+json") ||
    mime === "application/xml" ||
    mime.endsWith("+xml") ||
    mime === "application/javascript" ||
    mime === "application/x-javascript" ||
    mime === "application/typescript" ||
    mime === "application/x-yaml" ||
    mime === "application/yaml" ||
    mime === "application/toml"
  ) {
    return true;
  }
  return false;
}

/** 流式受限读取响应文本（超过 maxBytes 立即停止拉流，杜绝大文件撑爆进程内存） */
async function readResponseTextBounded(
  resp: Response,
  maxBytes: number
): Promise<{ text: string; byteTruncated: boolean }> {
  if (!resp.body) {
    const fallback = await resp.text();
    return { text: fallback, byteTruncated: false };
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let byteTruncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        const remain = maxBytes - totalBytes;
        if (remain > 0) {
          chunks.push(value.subarray(0, remain));
          totalBytes += remain;
        }
        byteTruncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 忽略
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return { text: decoder.decode(merged), byteTruncated };
}

async function searchWithBocha(query: string, count: number, apiKey: string, signal?: AbortSignal) {
  const resp = await fetch("https://api.bochaai.com/v1/web-search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ query, count, summary: true }),
    signal: combineTimeoutSignal(signal, 15000),
  });
  if (!resp.ok) {
    throw new Error(`博查搜索 API 返回 HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    data?: {
      webPages?: {
        value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }>;
      };
    };
  };
  const rows = data?.data?.webPages?.value || [];
  const results: SearchResultItem[] = rows.slice(0, count).map((r) => ({
    title: String(r.name || "").trim(),
    url: String(r.url || "").trim(),
    snippet: String(r.summary || r.snippet || "").trim(),
  }));
  return { providerLabel: "博查 Bocha", answer: "", results };
}

async function searchWithTavily(query: string, count: number, apiKey: string, signal?: AbortSignal) {
  const resp = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: count,
      include_answer: true,
      search_depth: "basic",
    }),
    signal: combineTimeoutSignal(signal, 15000),
  });
  if (!resp.ok) {
    throw new Error(`Tavily API 返回 HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const results: SearchResultItem[] = (data.results || []).slice(0, count).map((r) => ({
    title: String(r.title || "").trim(),
    url: String(r.url || "").trim(),
    snippet: String(r.content || "").trim(),
  }));
  return { providerLabel: "Tavily", answer: String(data.answer || "").trim(), results };
}

async function searchWithBrave(query: string, count: number, apiKey: string, signal?: AbortSignal) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const resp = await fetch(url, {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
    signal: combineTimeoutSignal(signal, 15000),
  });
  if (!resp.ok) {
    throw new Error(`Brave Search API 返回 HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  const results: SearchResultItem[] = (data.web?.results || []).slice(0, count).map((r) => ({
    title: String(r.title || "").trim(),
    url: String(r.url || "").trim(),
    snippet: String(r.description || "").trim(),
  }));
  return { providerLabel: "Brave Search", answer: "", results };
}

/** 免配置免费搜索源（Bing RSS 开放源，严格不绕过任何反爬/验证码） */
async function searchWithFreeOpenSource(query: string, count: number, signal?: AbortSignal) {
  const results: SearchResultItem[] = [];
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  // 1. Bing 国际/国内通用 RSS 开放摘要源
  try {
    const bingUrl = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
    const resp = await fetch(bingUrl, {
      headers: { "User-Agent": ua, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" },
      signal: combineTimeoutSignal(signal, 12000),
    });
    if (resp.ok) {
      const xml = await resp.text();
      const itemRe = /<item>([\s\S]*?)<\/item>/gi;
      let m: RegExpExecArray | null;
      while ((m = itemRe.exec(xml)) !== null && results.length < count) {
        const block = m[1];
        const t = /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] || "";
        const link = /<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] || "";
        const desc = /<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] || "";
        const cleanTitle = stripTags(t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
        const cleanUrl = decodeHtmlEntities(link.trim());
        const cleanDesc = stripTags(desc.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
        if (cleanTitle && /^https?:\/\//i.test(cleanUrl)) {
          results.push({ title: cleanTitle, url: cleanUrl, snippet: cleanDesc });
        }
      }
    }
  } catch {
    if (signal?.aborted) throw new Error("搜索已中止");
  }

  // 2. 若 Bing RSS 无结果，回退 DuckDuckGo HTML 轻页（仅静态解析，200 状态码才取结果，严格不绕验证）
  if (results.length === 0 && !signal?.aborted) {
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const resp = await fetch(ddgUrl, {
        headers: { "User-Agent": ua },
        signal: combineTimeoutSignal(signal, 10000),
      });
      if (resp.status === 200) {
        const html = await resp.text();
        const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
        const links: Array<{ url: string; title: string }> = [];
        const snippets: string[] = [];
        let m: RegExpExecArray | null;
        while ((m = linkRe.exec(html)) !== null && links.length < count) {
          let href = decodeHtmlEntities(m[1]);
          const uddg = /[?&]uddg=([^&]+)/.exec(href);
          if (uddg) {
            try {
              href = decodeURIComponent(uddg[1]);
            } catch {
              // 保留原值
            }
          }
          if (/^https?:\/\//i.test(href)) {
            links.push({ url: href, title: stripTags(m[2]) });
          }
        }
        while ((m = snippetRe.exec(html)) !== null && snippets.length < count) {
          snippets.push(stripTags(m[1]));
        }
        for (let i = 0; i < links.length; i++) {
          results.push({
            title: links[i].title,
            url: links[i].url,
            snippet: snippets[i] || "",
          });
        }
      }
    } catch {
      // 忽略网络错误，由调用方给出友好提示
    }
  }

  return { providerLabel: "免费开放搜索源", answer: "", results };
}

export default function (pi: ExtensionAPI) {
  // 1. 联网搜索工具：web_search
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      "联网搜索最新文档、技术资料、报错解决方案或实时资讯，返回结构化标题、链接与摘要（无需手写 curl 抓网页乱码）。",
    promptSnippet: "Search the web for up-to-date docs, errors, or real-time information",
    promptGuidelines: [
      "Use web_search when the user asks for recent news, real-time data, or up-to-date library documentation.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "搜索关键词（建议精准简洁，技术问题可附带英文术语或版本号）" }),
      count: Type.Optional(
        Type.Number({ description: "返回结果条数（默认 5，范围 1~10）", minimum: 1, maximum: 10 })
      ),
    }),

    async execute(_toolCallId, params, signal) {
      const query = String(params.query || "").trim();
      if (!query) {
        return {
          content: [{ type: "text", text: "搜索关键词不能为空。" }],
          details: { results: [] },
        };
      }
      const count = Math.min(10, Math.max(1, Math.round(Number(params.count) || 5)));
      const cfg = loadWebSearchConfig();

      try {
        let res: { providerLabel: string; answer: string; results: SearchResultItem[] };
        if (cfg.provider === "bocha" && cfg.apiKey) {
          res = await searchWithBocha(query, count, cfg.apiKey, signal);
        } else if (cfg.provider === "tavily" && cfg.apiKey) {
          res = await searchWithTavily(query, count, cfg.apiKey, signal);
        } else if (cfg.provider === "brave" && cfg.apiKey) {
          res = await searchWithBrave(query, count, cfg.apiKey, signal);
        } else {
          res = await searchWithFreeOpenSource(query, count, signal);
        }

        if (res.results.length === 0 && !res.answer) {
          return {
            content: [
              {
                type: "text",
                text: `通过 ${res.providerLabel} 搜索「${query}」暂未返回结果（可能是免费搜索源限流或网络不可达）。可在 Pi Shell「设置 → 扩展与习惯 → 联网搜索」配置免费的博查或 Tavily API Key 以获得更稳定搜索。`,
              },
            ],
            details: { provider: res.providerLabel, query, results: [] },
          };
        }

        const lines: string[] = [`[${res.providerLabel}] 搜索「${query}」共返回 ${res.results.length} 条结果：`];
        if (res.answer) {
          lines.push(`\n摘要：${res.answer}`);
        }
        res.results.forEach((item, idx) => {
          lines.push(`\n${idx + 1}. ${item.title}\n   URL: ${item.url}${item.snippet ? `\n   摘要: ${item.snippet}` : ""}`);
        });

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { provider: res.providerLabel, query, results: res.results },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `联网搜索失败：${msg}` }],
          details: { query, error: msg, results: [] },
        };
      }
    },
  });

  // 2. 纯净网页正文抓取工具：web_fetch
  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      "抓取指定公开 http(s) 网页或接口内容，自动剥离 HTML 脚本/广告/导航噪音，转换为清爽 Markdown 正文返回，保护上下文不被撑爆。",
    promptSnippet: "Fetch a URL and extract clean readable Markdown content without HTML noise",
    promptGuidelines: [
      "Use web_fetch to read public documentation pages, articles, or JSON endpoints cleanly instead of dumping raw HTML with curl.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "目标网页完整地址（必须以 http:// 或 https:// 开头，仅限公开网页地址）" }),
      maxChars: Type.Optional(
        Type.Number({
          description: "最大返回字符数（默认 14000，上限 32000）",
          minimum: 1000,
          maximum: 32000,
        })
      ),
    }),

    async execute(_toolCallId, params, signal) {
      const targetUrl = String(params.url || "").trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        return {
          content: [{ type: "text", text: "web_fetch 仅支持 http:// 或 https:// 网址。" }],
          details: { url: targetUrl, ok: false },
        };
      }
      if (isBlockedLoopbackOrMetadataUrl(targetUrl)) {
        return {
          content: [
            {
              type: "text",
              text: "出于安全限制，web_fetch 不支持访问 localhost / 127.0.0.1 等本机回环地址。如需在桌面端查看本地前端开发服务（如 127.0.0.1:5173），请使用 builtin_browser_open。",
            },
          ],
          details: { url: targetUrl, ok: false, blocked: true },
        };
      }
      const maxChars = Math.min(32000, Math.max(1000, Math.round(Number(params.maxChars) || 14000)));

      try {
        const resp = await fetch(targetUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          },
          redirect: "follow",
          signal: combineTimeoutSignal(signal, 15000),
        });

        // 防止公网链接 302 重定向到本机回环地址（SSRF 防护）
        if (resp.url && isBlockedLoopbackOrMetadataUrl(resp.url)) {
          await resp.body?.cancel().catch(() => {});
          return {
            content: [{ type: "text", text: `抓取被拦截：目标地址重定向到了受限的本地回环地址（${resp.url}）。` }],
            details: { url: resp.url, ok: false, blocked: true },
          };
        }

        if (!resp.ok) {
          await resp.body?.cancel().catch(() => {});
          return {
            content: [{ type: "text", text: `抓取失败：${targetUrl} 返回 HTTP ${resp.status} ${resp.statusText}` }],
            details: { url: targetUrl, status: resp.status, ok: false },
          };
        }

        const contentType = (resp.headers.get("content-type") || "").toLowerCase();
        if (!isReadableTextContentType(contentType)) {
          await resp.body?.cancel().catch(() => {});
          return {
            content: [
              {
                type: "text",
                text: `抓取已跳过：${targetUrl} 返回的是非文本/二进制内容（Content-Type: ${contentType || "unknown"}），web_fetch 仅支持 HTML/JSON/纯文本页面。`,
              },
            ],
            details: { url: resp.url || targetUrl, contentType, ok: false },
          };
        }

        const { text: rawText, byteTruncated } = await readResponseTextBounded(resp, MAX_FETCH_BYTES);
        const finalUrl = resp.url || targetUrl;
        let title = "";
        let output = rawText;

        if (contentType.includes("html") || /^\s*<!doctype html|^\s*<html/i.test(rawText)) {
          const parsed = htmlToCleanMarkdown(rawText, finalUrl);
          title = parsed.title;
          output = parsed.markdown;
        } else if (contentType.includes("json")) {
          try {
            output = JSON.stringify(JSON.parse(rawText), null, 2);
          } catch {
            output = rawText;
          }
        }

        const truncated = output.length > maxChars || byteTruncated;
        const bodySlice =
          output.length > maxChars
            ? `${output.slice(0, maxChars)}\n\n...[正文过长，已安全截断于 ${maxChars} 字符]`
            : byteTruncated
              ? `${output}\n\n...[原始响应超过 2MB，已流式安全截断]`
              : output;

        const header = [
          `URL: ${finalUrl}`,
          title ? `标题: ${title}` : "",
          `长度: ${output.length} 字符${truncated ? "（已截断）" : ""}`,
        ]
          .filter(Boolean)
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: `${header}\n\n${bodySlice || "（页面正文为空，若为纯客户端 SPA 渲染页可改用 builtin_browser_open 查看）"}`,
            },
          ],
          details: { url: finalUrl, title, ok: true, truncated, charCount: output.length },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `抓取 ${targetUrl} 失败：${msg}` }],
          details: { url: targetUrl, ok: false, error: msg },
        };
      }
    },
  });
}
