/**
 * [INPUT]: Notion 发布日期，可选的当前时间戳。
 * [OUTPUT]: 发布时间戳与到期判断。
 * [POS]: 静态博客、校对预览、自动构建和邮件共用的纯函数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

/** @param {string | null | undefined} value */
export function publishDueTime(value) {
  if (!value) return null;
  const local = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T19:00:00+08:00` : value;
  const time = Date.parse(local);
  return Number.isFinite(time) ? time : null;
}

/** @param {{publishedAt?: string | null}} post */
export function isReleased(post, now = Date.now()) {
  // 保留旧文章缺少日期时的展示规则。邮件另要求能解析有效日期。
  return (publishDueTime(post?.publishedAt) ?? 0) <= now;
}
