/**
 * ============================================================
 * 【模块说明】Pi Shell 分支书签标记与快速定位扩展（extensions/bookmark.ts）
 * 【对标能力】官方 examples/extensions/bookmark.ts 交互增强版
 * 【核心机制（100% 官方 ExtensionAPI，零 System Prompt Token 占用）】
 *   1. `/bookmark [标签]`：为当前分支最近一条助手消息（若尚无助手消息则回退最近一条用户消息）
 *      打上原生标签 `pi.setLabel(entry.id, label)`，无缝联动分支树（TreeDrawer）书签徽章与过滤；
 *   2. `/unbookmark`：移除当前分支最近一个已打书签节点的标签；
 *   3. `/bookmarks`：列出当前分支全部书签，在交互模式下通过 `ctx.ui.select(..., { signal })`
 *      一键选择定位，并在调用 `ctx.navigateTree(entryId)` 切换分支游标前经 `ctx.ui.confirm(..., { signal })`
 *      二次确认，杜绝误切丢失当前上下文。
 * ============================================================
 */
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";

export interface BookmarkItem {
  entry: SessionEntry;
  label: string;
  roleLabel: string;
  preview: string;
  optionText: string;
}

/** 提取会话条目简短单行文本预览 */
export function extractEntryPreview(entry: SessionEntry, maxLen = 36): string {
  if (entry.type === "message") {
    const msg = entry.message;
    const content = msg && "content" in msg ? msg.content : undefined;
    let raw = "";
    if (typeof content === "string") {
      raw = content;
    } else if (Array.isArray(content)) {
      raw = content
        .filter(
          (part): part is { type: "text"; text: string } =>
            Boolean(part) &&
            typeof part === "object" &&
            "type" in part &&
            part.type === "text" &&
            "text" in part &&
            typeof part.text === "string"
        )
        .map((part) => part.text)
        .join(" ");
    } else if (msg && "command" in msg && typeof msg.command === "string") {
      raw = `$ ${msg.command}`;
    }
    const singleLine = raw.replace(/\s+/g, " ").trim();
    if (!singleLine) return "";
    return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen)}…` : singleLine;
  }
  if (entry.type === "compaction") {
    const s = (entry.summary || "").replace(/\s+/g, " ").trim();
    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
  }
  return "";
}

function getEntryRoleLabel(entry: SessionEntry): string {
  if (entry.type === "message") {
    if (entry.message.role === "assistant") return "助手";
    if (entry.message.role === "user") return "用户";
    return String(entry.message.role || "消息");
  }
  if (entry.type === "compaction") return "压缩摘要";
  if (entry.type === "branch_summary") return "分支摘要";
  return entry.type;
}

/** 在当前分支查找待打书签的目标消息（优先最近助手消息，若无则回退最近用户消息） */
export function findBookmarkTargetEntry(entries: SessionEntry[]): SessionEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "assistant") {
      return entry;
    }
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") {
      return entry;
    }
  }
  return undefined;
}

function formatDefaultLabel(entry: SessionEntry): string {
  const preview = extractEntryPreview(entry, 16);
  if (preview) {
    return preview;
  }
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `书签 ${hh}:${mm}:${ss}`;
}

/** 收集分支上全部已标记书签的条目 */
export function collectBranchBookmarks(
  branch: SessionEntry[],
  getLabel: (id: string) => string | undefined
): BookmarkItem[] {
  const items: BookmarkItem[] = [];
  for (const entry of branch) {
    const label = getLabel(entry.id);
    if (!label) continue;
    const roleLabel = getEntryRoleLabel(entry);
    const preview = extractEntryPreview(entry, 34);
    const idx = items.length + 1;
    const shortId = entry.id.slice(0, 8);
    const optionText = `#${idx} [${roleLabel}] ${label}${preview && preview !== label ? ` — ${preview}` : ""} (${shortId})`;
    items.push({
      entry,
      label,
      roleLabel,
      preview,
      optionText,
    });
  }
  return items;
}

export default function (pi: ExtensionAPI) {
  // 子代理内部不注册书签交互命令
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  const getActiveBranchEntries = (ctx: {
    sessionManager: { getBranch?: () => SessionEntry[]; getEntries: () => SessionEntry[] };
  }): SessionEntry[] => {
    const branch = ctx.sessionManager.getBranch?.();
    if (Array.isArray(branch) && branch.length > 0) {
      return branch;
    }
    return ctx.sessionManager.getEntries();
  };

  // 1. /bookmark [标签]：为最近一条助手消息（若无则最近用户消息）打书签
  pi.registerCommand("bookmark", {
    description: "为当前分支最近一条消息添加书签（用法：/bookmark [标签]）",
    handler: async (args, ctx) => {
      const branch = getActiveBranchEntries(ctx);
      const target = findBookmarkTargetEntry(branch);
      if (!target) {
        ctx.ui.notify("当前分支暂无可标记的消息节点", "warning");
        return;
      }

      const label = (args || "").trim() || formatDefaultLabel(target);
      pi.setLabel(target.id, label);
      const roleLabel = getEntryRoleLabel(target);
      ctx.ui.notify(`已为最近一条${roleLabel}消息添加书签：「${label}」`, "info");
    },
  });

  // 2. /unbookmark：移除最近一个已打书签节点的标签
  pi.registerCommand("unbookmark", {
    description: "移除当前分支最近一个书签标记",
    handler: async (_args, ctx) => {
      const branch = getActiveBranchEntries(ctx);
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i];
        const label = ctx.sessionManager.getLabel(entry.id);
        if (label) {
          pi.setLabel(entry.id, undefined);
          ctx.ui.notify(`已移除书签：「${label}」`, "info");
          return;
        }
      }

      // 若当前分支未找到，兜底检查整个会话记录中最近一个带书签的节点
      const allEntries = ctx.sessionManager.getEntries();
      for (let i = allEntries.length - 1; i >= 0; i--) {
        const entry = allEntries[i];
        const label = ctx.sessionManager.getLabel(entry.id);
        if (label) {
          pi.setLabel(entry.id, undefined);
          ctx.ui.notify(`已移除历史分支书签：「${label}」`, "info");
          return;
        }
      }

      ctx.ui.notify("当前会话未找到已标记的书签节点", "warning");
    },
  });

  // 3. /bookmarks：列出当前分支全部书签，支持交互选择与二次确认安全跳转
  pi.registerCommand("bookmarks", {
    description: "查看当前分支全部书签并可一键定位跳转",
    handler: async (_args, ctx) => {
      const branch = getActiveBranchEntries(ctx);
      const bookmarks = collectBranchBookmarks(branch, (id) => ctx.sessionManager.getLabel(id));

      if (bookmarks.length === 0) {
        ctx.ui.notify("当前分支暂无书签（可使用 /bookmark [标签] 为关键节点打书签）", "info");
        return;
      }

      if (!ctx.hasUI && ctx.mode !== "rpc" && ctx.mode !== "tui") {
        return;
      }

      const options = bookmarks.map((b) => b.optionText);
      const selected = await ctx.ui.select("选择要查看/定位的书签", options, {
        signal: ctx.signal,
      });

      if (!selected) {
        return;
      }

      const picked = bookmarks.find((b) => b.optionText === selected);
      if (!picked) {
        return;
      }

      const currentLeafId = ctx.sessionManager.getLeafId?.();
      if (currentLeafId && picked.entry.id === currentLeafId) {
        ctx.ui.notify(`当前已位于书签「${picked.label}」所在节点，无需切换分支。`, "info");
        return;
      }

      const previewInfo = picked.preview ? `\n节点摘要：${picked.preview}` : "";
      const confirmed = await ctx.ui.confirm(
        "确认切换分支树节点？",
        `即将跳转并定位至书签「${picked.label}」（${picked.roleLabel}节点）${previewInfo}\n\n切换后新消息将从该节点继续推进（原分支历史仍完整保存在会话树中，可随时切回）。确认切换吗？`,
        { signal: ctx.signal }
      );

      if (!confirmed) {
        ctx.ui.notify("已取消跳转，保持当前对话分支不变", "info");
        return;
      }

      try {
        const navResult = await ctx.navigateTree(picked.entry.id);
        if (navResult.cancelled) {
          ctx.ui.notify("分支树书签跳转已取消", "info");
          return;
        }
        ctx.ui.notify(`已定位至书签：「${picked.label}」`, "info");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.ui.notify(`跳转书签失败：${msg}`, "error");
      }
    },
  });
}
