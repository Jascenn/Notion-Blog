/**
 * [INPUT]: Notion 文章元数据和共享发布时间。
 * [OUTPUT]: 发布过滤器、已到期文章与公开链接验证。
 * [POS]: 周刊和欢迎邮件共用的文章查询。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// 博客库元数据查询：欢迎邮件与周刊只需要标题/slug/摘要/封面/日期，
// 不取正文 Markdown（原 getPostsOnly 会逐篇拉正文，Worker 里没必要）。
// 过滤口径与原 src/lib/notion.ts 一致：已发布、中文、Type 为 Post/Announcement。

import { publishDueTime } from './release.js';
import { notionToken, plainText, queryDataSource, resolveBlogDataSourceId } from './notion.js';

export function publishedFilter() {
  return {
    or: [
      { property: 'Status', select: { equals: '✅ Published' } },
      { property: 'Published', checkbox: { equals: true } },
    ],
  };
}

function chineseFilter() {
  return {
    or: [
      { property: 'Language', select: { equals: '🇨🇳 Zh-CN' } },
      { property: 'Language', select: { is_empty: true } },
    ],
  };
}

export function articleTypeFilter() {
  return {
    or: [
      { property: 'Type', select: { equals: '📝 Post' } },
      { property: 'Type', select: { equals: '📣 Announcement' } },
    ],
  };
}

// 与原 post-type.ts 一致：按关键词识别，认不出不当文章（失败关闭）
export function parsePostType(rawName) {
  const raw = (rawName || '').toString().toLowerCase();
  if (!raw) return 'unknown';
  if (raw.includes('config')) return 'config';
  if (raw.includes('page')) return 'page';
  if (raw.includes('announcement')) return 'announcement';
  if (raw.includes('post')) return 'post';
  return 'unknown';
}

const EXPIRING_HOST_SUFFIXES = ['.amazonaws.com', '.notion.so'];

function isExpiringNotionUrl(url) {
  if (!url) return false;
  try {
    const { hostname } = new URL(url);
    return EXPIRING_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

/** 与原 src/lib/notion-image.ts 的 toProxiedImageUrl 一致 */
export function toProxiedImageUrl(url, { blockId, pageId } = {}) {
  if (!url || !isExpiringNotionUrl(url)) return url || '';
  const params = new URLSearchParams();
  if (blockId) params.set('b', blockId);
  if (pageId) params.set('p', pageId);
  if (blockId || pageId) {
    try {
      params.set('v', new URL(url).pathname);
    } catch {
      // URL 已校验过；这里只保留无签名兜底
    }
  } else {
    params.set('u', url);
  }
  return `/api/notion-image?${params.toString()}`;
}

function parsePost(page, siteUrl) {
  const coverRaw = page.cover?.external?.url || page.cover?.file?.url || null;
  const cover = toProxiedImageUrl(coverRaw, { pageId: page.id });
  const publishedAt = page.properties?.['Published Date']?.date?.start || page.last_edited_time;
  return {
    id: page.id,
    title: plainText(page.properties?.Title?.title),
    slug: plainText(page.properties?.Slug?.rich_text),
    // 原实现 Summary 为空时用正文前 150 字兜底；这里不拉正文，只用 Summary（已知差异）
    excerpt: plainText(page.properties?.Summary?.rich_text),
    publishedAt,
    releaseAt: publishDueTime(publishedAt),
    type: parsePostType(page.properties?.Type?.select?.name),
    coverUrl: cover ? (cover.startsWith('http') ? cover : `${siteUrl}${cover}`) : undefined,
  };
}

export function blogConfigured(env) {
  return Boolean(notionToken(env) && (env.NOTION_DATABASE_ID || env.NOTION_DATA_SOURCE_ID));
}

/**
 * 已发布中文文章元数据，按 Published Date 倒序。
 * 博客库未配置时返回空数组（欢迎邮件降级为无文章列表，不阻断确认流程）。
 */
export async function listPublishedPosts(env, siteUrl, { pageSize = 100, now = Date.now() } = {}) {
  if (!blogConfigured(env)) return [];
  const dataSourceId = await resolveBlogDataSourceId(env);
  if (!dataSourceId) return [];
  const response = await queryDataSource(env, dataSourceId, {
    filter: { and: [publishedFilter(), chineseFilter(), articleTypeFilter()] },
    sorts: [{ property: 'Published Date', direction: 'descending' }],
    page_size: pageSize,
  });
  return (response.results || [])
    .map((page) => parsePost(page, siteUrl))
    .filter(({ slug, releaseAt }) => slug && slug !== 'about' && releaseAt !== null && releaseAt <= now)
    .sort((a, b) => b.releaseAt - a.releaseAt);
}

// 只读页头，避免为验证链接下载整篇长文。
async function readHead(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let head = '';
  try {
    while (head.length < 65536 && !head.includes('</head>')) {
      const { done, value } = await reader.read();
      if (done) break;
      head += decoder.decode(value, { stream: true });
    }
    return head.split('</head>', 1)[0];
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// 只请求本站单篇文章。拒绝重定向、错误模板和返回 200 的首页兜底。
async function readablePost(post, siteUrl) {
  if (!/^[\p{L}\p{N}_-]+$/u.test(post.slug)) return null;
  const url = new URL(`/${post.slug}`, siteUrl).href;
  let response;
  try {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return null;
    const head = await readHead(response.body);
    const canonical = head.match(/<link\b(?=[^>]*\brel=["']canonical["'])[^>]*\bhref=["']([^"']+)["']/i)?.[1];
    if (!canonical || new URL(canonical, url).href !== url) return null;
    return { ...post, url };
  } catch {
    return null;
  } finally {
    if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
  }
}

export async function readablePosts(posts, siteUrl) {
  const verified = [];
  for (let index = 0; index < posts.length; index += 4) {
    const batch = posts.slice(index, index + 4);
    const results = await Promise.all(batch.map((post) => readablePost(post, siteUrl)));
    verified.push(...results.filter(Boolean));
  }
  return verified;
}
