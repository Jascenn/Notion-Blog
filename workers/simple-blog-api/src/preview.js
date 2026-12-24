// 预览门禁与 /api/preview 三端点，平移自远端 src/middleware.ts、
// src/lib/preview-embed.ts、src/lib/preview.ts、src/lib/notion-document.ts，
// 以及 notion.ts 的 getPreviewPostMetas / getPreviewMetasBySlug / toPreviewMeta /
// isReleased / getPostBySlug(includeUnpublished) 语义。
// PREVIEW_SECRET 只读 env，不落任何真值。/preview 页面路由不在 Worker 范围内，
// 这里只处理 /api/preview/*，门禁口径与 middleware matcher 一致（embed 端点也在门禁内）。

import { articleTypeFilter, parsePostType } from './blog.js';
import { timingSafeEqualString } from './crypto-util.js';
import { siteOrigin } from './newsletter.js';
import { notionFetch, plainText, queryDataSource, resolveBlogDataSourceId } from './notion.js';
import { getPageMarkdown } from './preview-markdown.js';

export const SITE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' blob: data: https: *.notion.so *.amazonaws.com; font-src 'self' data: https:; connect-src 'self' https:; frame-src 'self' https:;";
export const WORKBENCH_ORIGINS = ['http://127.0.0.1:8787', 'http://localhost:8787'];
const EMBED_TTL_SECONDS = 2 * 60 * 60;
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

// ---- 单篇嵌入凭据（平移 preview-embed.ts，密钥派生与 TTL 不变，旧凭据继续有效）----

function base64url(bytes) {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64url(value) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function embedKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`preview-embed:v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createPreviewEmbedToken(slug, parentOrigin, secret, now = Date.now()) {
  if (!secret || !SLUG_RE.test(slug) || !WORKBENCH_ORIGINS.includes(parentOrigin)) {
    throw new Error('Invalid preview embed request');
  }
  const claim = { slug, parentOrigin, expiresAt: Math.floor(now / 1000) + EMBED_TTL_SECONDS };
  const payload = base64url(new TextEncoder().encode(JSON.stringify(claim)));
  const signature = await crypto.subtle.sign('HMAC', await embedKey(secret), new TextEncoder().encode(payload));
  return { token: `${payload}.${base64url(new Uint8Array(signature))}`, claim };
}

export async function verifyPreviewEmbedToken(token, secret, now = Date.now()) {
  try {
    if (!secret || typeof token !== 'string' || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, signature] = parts;
    const valid = await crypto.subtle.verify('HMAC', await embedKey(secret), decodeBase64url(signature), new TextEncoder().encode(payload));
    if (!valid) return null;
    const claim = JSON.parse(new TextDecoder().decode(decodeBase64url(payload)));
    if (typeof claim.slug !== 'string' || !SLUG_RE.test(claim.slug) || !WORKBENCH_ORIGINS.includes(claim.parentOrigin)) return null;
    const current = Math.floor(now / 1000);
    if (!Number.isInteger(claim.expiresAt) || claim.expiresAt <= current || claim.expiresAt > current + EMBED_TTL_SECONDS) return null;
    return claim;
  } catch {
    return null;
  }
}

export function embedAllowsPath(pathname, claim) {
  const slug = claim.slug;
  return [
    `/preview/compare/${slug}`,
    `/api/preview/compare/${slug}`,
    `/preview/original/${slug}`,
    `/preview/optimized/en/${slug}`,
  ].includes(pathname);
}

// ---- 门禁（平移 middleware.ts）----

function isLocalHost(hostname) {
  const host = String(hostname || '').replace(/^\[(.*)\]$/, '$1');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** 私有响应头：与 middleware withPrivateHeaders 一致；embed 放行时删 X-Frame-Options 并放宽 frame-ancestors */
export function applyPrivateHeaders(response, embedClaim = null) {
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  response.headers.set('Referrer-Policy', 'no-referrer');
  if (embedClaim) {
    response.headers.delete('X-Frame-Options');
    response.headers.set('Content-Security-Policy', `${SITE_CSP} frame-ancestors 'self' ${embedClaim.parentOrigin};`);
  } else {
    response.headers.set('X-Frame-Options', 'SAMEORIGIN');
    response.headers.set('Content-Security-Policy', `${SITE_CSP} frame-ancestors 'self';`);
  }
  return response;
}

export function gateDenied(message, status) {
  return {
    allowed: false,
    embedClaim: null,
    response: applyPrivateHeaders(new Response(message, {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })),
  };
}

/**
 * 门禁校验，分支顺序与 middleware 一致：
 * query 带 token 直接 401；embedToken（query 或 Authorization: PreviewEmbed）
 * 验签且路径在单篇白名单内才放行；无 PREVIEW_SECRET 时本地开发放行、其余 503；
 * 否则 Bearer 等于 PREVIEW_SECRET 才放行。
 * Worker 没有 NODE_ENV 进程变量：env.NODE_ENV 设为 production 时本地也不放行，
 * 未设时按 host 判断（wrangler dev 的 localhost 放行，线上域名 503）。
 */
export async function previewGate(request, env, url = new URL(request.url)) {
  const secret = env.PREVIEW_SECRET || '';
  if (url.searchParams.has('token')) {
    return gateDenied('Open this preview from the workbench.', 401);
  }
  const authorization = request.headers.get('authorization') || '';
  const embedToken = url.searchParams.get('embedToken')
    || (/^PreviewEmbed\s+/i.test(authorization) ? authorization.replace(/^PreviewEmbed\s+/i, '') : '');
  if (embedToken) {
    const claim = await verifyPreviewEmbedToken(embedToken, secret);
    if (!claim || !embedAllowsPath(url.pathname, claim)) {
      return gateDenied('Preview embed session expired or invalid.', 401);
    }
    return { allowed: true, embedClaim: claim, response: null };
  }

  if (!secret) {
    if (env.NODE_ENV !== 'production' && isLocalHost(url.hostname)) {
      return { allowed: true, embedClaim: null, response: null };
    }
    return gateDenied('Preview is disabled: PREVIEW_SECRET is not configured.', 503);
  }

  const bearer = /^Bearer (\S+)$/i.exec(authorization)?.[1] || '';
  if (!bearer || !timingSafeEqualString(bearer, secret)) {
    return gateDenied('Preview access denied.', 401);
  }
  return { allowed: true, embedClaim: null, response: null };
}

// ---- 发布口径（平移 notion.ts：纯日期按北京时间当天 19:00 放出）----

const RELEASE_HOUR = 19;
const RELEASE_OFFSET = '+08:00';

function releaseTime(publishedAt) {
  if (!publishedAt) return 0;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(publishedAt);
  const value = dateOnly ? `${publishedAt}T${RELEASE_HOUR}:00:00${RELEASE_OFFSET}` : publishedAt;
  const time = Date.parse(value);
  return Number.isNaN(time) ? 0 : time;
}

export function isReleased(post, now = Date.now()) {
  return releaseTime(post?.publishedAt) <= now;
}

function statusOf(meta) {
  if (!meta.published) return 'draft';
  return isReleased({ publishedAt: meta.publishedAt }) ? 'published' : 'scheduled';
}

// ---- Notion 元数据（平移 toPreviewMeta / queryPreviewPages / getPreview*Metas）----
// 预览含草稿与定时文章：不加 publishedFilter（includeUnpublished 语义），
// 只按 articleTypeFilter 取 Post / Announcement 两类。

const LANGUAGE_NAME = { zh: '🇨🇳 Zh-CN', en: '🇺🇸 En-US' };

function languageFilter(locale) {
  if (locale === 'en') {
    return { property: 'Language', select: { equals: LANGUAGE_NAME.en } };
  }
  // Existing Chinese records include a few legacy rows without Language.
  return {
    or: [
      { property: 'Language', select: { equals: LANGUAGE_NAME.zh } },
      { property: 'Language', select: { is_empty: true } },
    ],
  };
}

function parseLanguage(page) {
  return page.properties?.Language?.select?.name === LANGUAGE_NAME.en ? 'en' : 'zh';
}

function isArticleRecord(type, slug) {
  if (type !== 'post' && type !== 'announcement') return false;
  if (slug === 'about') return false;
  return true;
}

function toPreviewMeta(page) {
  const slug = plainText(page.properties?.Slug?.rich_text).trim();
  const type = parsePostType(page.properties?.Type?.select?.name);
  if (!slug || !isArticleRecord(type, slug)) return null;
  return {
    id: page.id,
    title: plainText(page.properties?.Title?.title),
    slug,
    excerpt: plainText(page.properties?.Summary?.rich_text),
    published:
      page.properties?.Status?.select?.name === '✅ Published'
      || Boolean(page.properties?.Published?.checkbox),
    publishedAt:
      page.properties?.['Published Date']?.date?.start
      || page.last_edited_time
      || new Date().toISOString(),
    updatedAt: page.last_edited_time,
    language: parseLanguage(page),
    pageUrl: `https://www.notion.so/${page.id.replace(/-/g, '')}`,
    publicUrl: page.public_url || '',
  };
}

async function queryPreviewPages(env, filter) {
  const dataSourceId = await resolveBlogDataSourceId(env);
  if (!dataSourceId) throw new Error('NOTION_DATABASE_ID is missing');
  const pages = [];
  let cursor;
  for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
    const data = await queryDataSource(env, dataSourceId, {
      filter,
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    pages.push(...(data.results || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return pages;
}

export async function getPreviewPostMetas(env) {
  const pages = await queryPreviewPages(env, {
    and: [
      articleTypeFilter(),
      { property: 'Slug', rich_text: { is_not_empty: true } },
    ],
  });
  return pages.map(toPreviewMeta).filter(Boolean);
}

export async function getPreviewMetasBySlug(env, slug) {
  const pages = await queryPreviewPages(env, {
    and: [
      articleTypeFilter(),
      { property: 'Slug', rich_text: { equals: slug } },
    ],
  });
  return pages.map(toPreviewMeta).filter(Boolean);
}

/**
 * 平移 getPostBySlug(slug, locale, includeUnpublished=true, { noCache: true })：
 * 按语言与 slug 查第一条，白名单类型才认，不查 Published、不查发布时间；
 * 查询失败返回 null，正文失败给占位文案（与原实现一致）。
 */
async function getPreviewPostBySlug(env, slug, locale) {
  try {
    const dataSourceId = await resolveBlogDataSourceId(env);
    if (!dataSourceId) throw new Error('NOTION_DATABASE_ID is missing');
    const data = await queryDataSource(env, dataSourceId, {
      filter: {
        and: [
          languageFilter(locale),
          { property: 'Slug', rich_text: { equals: slug } },
        ],
      },
    });
    const page = (data.results || [])[0];
    if (!page) return null;
    const kind = parsePostType(page.properties?.Type?.select?.name);
    const pageSlug = plainText(page.properties?.Slug?.rich_text);
    if (!isArticleRecord(kind, pageSlug)) return null;

    let content;
    try {
      content = await getPageMarkdown(env, page.id);
    } catch (contentError) {
      console.error(`[preview] 获取文章内容失败 ${page.id}`, contentError);
      content = '内容暂时无法加载，请稍后再试。';
    }
    return {
      id: page.id,
      title: plainText(page.properties?.Title?.title),
      slug: pageSlug,
      excerpt: plainText(page.properties?.Summary?.rich_text),
      content,
      publishedAt:
        page.properties?.['Published Date']?.date?.start
        || page.last_edited_time
        || new Date().toISOString(),
      updatedAt: page.last_edited_time,
      published:
        page.properties?.Status?.select?.name === '✅ Published'
        || Boolean(page.properties?.Published?.checkbox),
      type: kind,
      language: parseLanguage(page),
    };
  } catch (error) {
    console.error('[preview] 按 slug 获取文章失败', error);
    return null;
  }
}

// ---- Notion 原生块文档（平移 notion-document.ts）----

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function asArray(value) {
  return Array.isArray(value) ? value : [];
}
function asString(value) {
  return typeof value === 'string' ? value : '';
}
function mediaUrl(value) {
  const data = asObject(value);
  return asString(asObject(data.external).url) || asString(asObject(data.file).url) || asString(data.url);
}
function iconText(value) {
  const data = asObject(value);
  return asString(data.emoji) || mediaUrl(data);
}

export function notionSpans(value) {
  return asArray(value).map((item) => {
    const data = asObject(item);
    const annotation = asObject(data.annotations);
    const text = asObject(data.text);
    const mention = asObject(data.mention);
    return {
      text: asString(data.plain_text) || asString(text.content) || asString(asObject(data.equation).expression) || asString(asObject(mention.page).id),
      href: asString(data.href) || asString(asObject(text.link).url) || undefined,
      color: asString(annotation.color) || 'default',
      bold: annotation.bold === true,
      italic: annotation.italic === true,
      underline: annotation.underline === true,
      strikethrough: annotation.strikethrough === true,
      code: annotation.code === true,
    };
  });
}

function spansPlain(value) {
  return notionSpans(value).map((span) => span.text).join('');
}

export function notionProperties(value) {
  return Object.entries(asObject(value)).flatMap(([name, item]) => {
    const property = asObject(item);
    const type = asString(property.type);
    if (type === 'title') return [];
    const raw = property[type];
    const data = asObject(raw);
    let text = '';
    let href;
    let checked;
    let tags = [];
    if (type === 'rich_text') text = spansPlain(raw);
    else if (type === 'select' || type === 'status' || type === 'multi_select') {
      tags = (type === 'multi_select' ? asArray(raw) : raw ? [raw] : [])
        .map((tag) => ({ name: asString(asObject(tag).name), color: asString(asObject(tag).color) || 'default' }));
    } else if (type === 'checkbox') checked = raw === true;
    else if (type === 'date') text = [asString(data.start), asString(data.end)].filter(Boolean).join(' → ');
    else if (type === 'people') text = asArray(raw).map((person) => asString(asObject(person).name)).filter(Boolean).join(', ');
    else if (type === 'files') text = asArray(raw).map((file) => asString(asObject(file).name)).filter(Boolean).join(', ');
    else if (type === 'relation') text = asArray(raw).map((page) => asString(asObject(page).id)).join(', ');
    else if (type === 'formula') {
      const formulaValue = data[asString(data.type)];
      text = typeof formulaValue === 'boolean' ? String(formulaValue)
        : typeof formulaValue === 'number' ? String(formulaValue)
          : asString(formulaValue) || asString(asObject(formulaValue).start);
    } else if (typeof raw === 'number') text = String(raw);
    else if (typeof raw === 'string') text = raw;
    else if (type === 'unique_id') text = `${asString(data.prefix)}${data.number ?? ''}`;
    else if (type === 'rollup') text = typeof data.number === 'number' ? String(data.number) : asString(asObject(data.date).start);
    else text = asString(data.name);
    if (type === 'url') href = text || undefined;
    if (type === 'email') href = text ? `mailto:${text}` : undefined;
    return [{ name, type, text, href, tags, checked }];
  }).sort((first, second) => first.name.localeCompare(second.name, 'en'));
}

export function notionBlock(value, children = []) {
  const block = asObject(value);
  const type = asString(block.type);
  const data = asObject(block[type]);
  const expression = asString(data.expression);
  return {
    id: asString(block.id),
    type,
    text: notionSpans(data.rich_text ?? (expression ? [{ plain_text: expression }] : undefined)),
    caption: notionSpans(data.caption),
    children,
    color: asString(data.color) || 'default',
    url: mediaUrl(data),
    language: asString(data.language),
    checked: data.checked === true,
    icon: iconText(data.icon),
    cells: asArray(data.cells).map(notionSpans),
    columnHeader: data.has_column_header === true,
    rowHeader: data.has_row_header === true,
    toggleable: data.is_toggleable === true,
  };
}

// 平移 fetchNotionPreviewJson 的路径限制：只允许 pages/blocks 只读路径
async function fetchNotionPreviewJson(env, path) {
  if (!/^\/(pages|blocks)\/[a-f0-9-]+(?:\/children(?:\?.*)?)?$/i.test(path)) {
    throw new Error('Invalid Notion preview path');
  }
  return notionFetch(env, path);
}

export async function getNotionDocument(env, pageId) {
  let count = 0;
  async function children(parentId, ancestors = []) {
    if (ancestors.includes(parentId) || ancestors.length > 16) {
      throw new Error('Notion block nesting exceeds preview limits');
    }
    const values = [];
    const cursors = new Set();
    let cursor = '';
    do {
      const params = new URLSearchParams({ page_size: '100' });
      if (cursor) params.set('start_cursor', cursor);
      const response = await fetchNotionPreviewJson(env, `/blocks/${parentId}/children?${params}`);
      const batch = asArray(response.results);
      count += batch.length;
      if (count > 5000) throw new Error('Notion page exceeds preview block limit');
      values.push(...batch);
      cursor = response.has_more ? asString(response.next_cursor) : '';
      if (response.has_more && !cursor) throw new Error('Notion pagination is incomplete');
      if (cursor && cursors.has(cursor)) throw new Error('Notion pagination cursor repeated');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const result = [];
    for (let offset = 0; offset < values.length; offset += 3) {
      const batch = await Promise.all(values.slice(offset, offset + 3).map(async (value) => {
        const raw = asObject(value);
        const syncedId = asString(asObject(asObject(raw.synced_block).synced_from).block_id);
        const nested = raw.has_children || syncedId
          ? await children(syncedId || asString(raw.id), [...ancestors, parentId])
          : [];
        return notionBlock(raw, nested);
      }));
      result.push(...batch);
    }
    return result;
  }
  const [page, blocks] = await Promise.all([
    fetchNotionPreviewJson(env, `/pages/${pageId}`),
    children(pageId),
  ]);
  const titleProperty = Object.values(asObject(page.properties)).find((value) => asObject(value).type === 'title');
  return {
    id: pageId,
    title: spansPlain(asObject(titleProperty).title),
    icon: iconText(page.icon),
    cover: mediaUrl(page.cover),
    properties: notionProperties(page.properties),
    blocks,
  };
}

// ---- 快照与索引（平移 preview.ts，字段逐项一致）----

function toSnapshot(post, meta) {
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    content: post.content,
    published: meta.published,
    status: statusOf(meta),
    publishedAt: meta.publishedAt,
    updatedAt: meta.updatedAt,
    language: meta.language,
  };
}

export function previewRevision(metas) {
  return metas
    .slice()
    .sort((a, b) => a.language.localeCompare(b.language))
    .map((meta) => `${meta.id}:${meta.updatedAt}`)
    .join('|');
}

export async function buildPreviewSnapshot(env, slug) {
  const metas = await getPreviewMetasBySlug(env, slug);
  if (metas.length === 0) return null;

  const zhMeta = metas.find((meta) => meta.language === 'zh') || null;
  const enMeta = metas.find((meta) => meta.language === 'en') || null;
  const sourceMeta = zhMeta || enMeta;
  const [zhPost, enPost, sourceDocument] = await Promise.all([
    zhMeta ? getPreviewPostBySlug(env, slug, 'zh') : Promise.resolve(null),
    enMeta ? getPreviewPostBySlug(env, slug, 'en') : Promise.resolve(null),
    sourceMeta ? getNotionDocument(env, sourceMeta.id) : Promise.resolve(null),
  ]);

  const zh = zhPost && zhMeta ? toSnapshot(zhPost, zhMeta) : null;
  const en = enPost && enMeta ? toSnapshot(enPost, enMeta) : null;
  const source = zh || en;
  const base = siteOrigin(env);

  return {
    slug,
    revision: previewRevision(metas),
    checkedAt: new Date().toISOString(),
    notionUrl: source?.id ? `https://www.notion.so/${source.id.replace(/-/g, '')}` : '',
    notionPublicUrl: zhMeta?.publicUrl || enMeta?.publicUrl || '',
    onlineUrlZh: `${base}/${slug}`,
    onlineUrlEn: `${base}/en/${slug}`,
    source,
    sourceDocument,
    zh,
    en,
  };
}

export async function getPreviewIndex(env) {
  const metas = await getPreviewPostMetas(env);
  const grouped = new Map();
  for (const meta of metas) {
    const entry = grouped.get(meta.slug) || { zh: null, en: null };
    if (meta.language === 'en') entry.en = meta;
    else entry.zh = meta;
    grouped.set(meta.slug, entry);
  }

  const base = siteOrigin(env);
  return [...grouped.entries()]
    .map(([slug, entry]) => {
      const primary = entry.zh || entry.en;
      if (!primary) return null;
      return {
        slug,
        title: primary.title,
        titleZh: entry.zh?.title || '',
        titleEn: entry.en?.title || '',
        published: primary.published,
        status: statusOf(primary),
        publishedAt: primary.publishedAt,
        updatedAt: primary.updatedAt,
        hasEnglish: Boolean(entry.en),
        englishStatus: entry.en ? statusOf(entry.en) : null,
        notionUrl: primary.pageUrl,
        notionPublicUrl: primary.publicUrl,
        onlineUrl: `${base}/${slug}`,
        onlineUrlEn: `${base}/en/${slug}`,
      };
    })
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

// ---- 三端点（平移 api/preview/*/route.ts；私有头由门禁层统一覆盖，含 Cache-Control）----

function previewJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function handlePreviewPosts(env) {
  try {
    const items = await getPreviewIndex(env);
    return previewJson({ ok: true, generatedAt: new Date().toISOString(), count: items.length, items });
  } catch (error) {
    console.error('[preview] 读取博客文章列表失败', error);
    return previewJson({ ok: false, error: '读取博客文章列表失败' }, 502);
  }
}

async function handlePreviewCompare(env, slug, url) {
  if (!SLUG_RE.test(slug)) {
    return previewJson({ ok: false, error: 'slug 格式不正确' }, 400);
  }
  try {
    const since = url.searchParams.get('since') || '';
    const force = url.searchParams.get('force') === '1';
    const metas = await getPreviewMetasBySlug(env, slug);
    if (metas.length === 0) {
      return previewJson({ ok: false, error: '文章不存在' }, 404);
    }
    const revision = previewRevision(metas);
    const checkedAt = new Date().toISOString();
    if (!force && since && since === revision) {
      return previewJson({ ok: true, changed: false, revision, checkedAt });
    }
    const snapshot = await buildPreviewSnapshot(env, slug);
    if (!snapshot) {
      return previewJson({ ok: false, error: '文章不存在' }, 404);
    }
    return previewJson({ ok: true, changed: true, snapshot });
  } catch (error) {
    console.error(`[preview] 同步 Notion 内容失败 ${slug}`, error);
    return previewJson({ ok: false, error: '同步 Notion 内容失败' }, 502);
  }
}

async function handlePreviewEmbed(request, env, slug, url) {
  const parentOrigin = request.headers.get('origin') ?? url.searchParams.get('parentOrigin') ?? '';
  if (!SLUG_RE.test(slug) || !WORKBENCH_ORIGINS.includes(parentOrigin)) {
    return previewJson({ error: '不支持这个工作台地址或文章标识' }, 400);
  }
  try {
    const { token, claim } = await createPreviewEmbedToken(slug, parentOrigin, env.PREVIEW_SECRET || '');
    return previewJson({
      path: `/preview/compare/${slug}?workbench=1&embedToken=${token}`,
      expiresAt: claim.expiresAt,
    });
  } catch (error) {
    console.error('[preview] 创建校对预览失败', error);
    return previewJson({ error: '创建校对预览失败' }, 502);
  }
}

/**
 * /api/preview/* 入口：先过门禁（含 embed 端点本身），再分发三端点，
 * 所有响应统一套私有头。未知子路径 404、非 GET 405（原 Next 分别是 404 页与 405）。
 */
export async function handlePreviewRequest(request, env, url = new URL(request.url)) {
  const gate = await previewGate(request, env, url);
  if (!gate.allowed) return gate.response;

  const { pathname } = url;
  let response;
  if (request.method !== 'GET') {
    response = previewJson({ ok: false, error: 'Method not allowed' }, 405);
  } else if (pathname === '/api/preview/posts') {
    response = await handlePreviewPosts(env);
  } else if (pathname.startsWith('/api/preview/compare/')) {
    response = await handlePreviewCompare(env, pathname.slice('/api/preview/compare/'.length), url);
  } else if (pathname.startsWith('/api/preview/embed/')) {
    response = await handlePreviewEmbed(request, env, pathname.slice('/api/preview/embed/'.length), url);
  } else {
    response = previewJson({ ok: false, error: 'Not found' }, 404);
  }
  return applyPrivateHeaders(response, gate.embedClaim);
}
