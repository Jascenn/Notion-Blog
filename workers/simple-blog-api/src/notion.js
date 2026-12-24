// Notion API fetch 直调，替代 @notionhq/client。版本与原 src/lib/notion.ts 一致。

const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2026-03-11';

export function notionToken(env) {
  return env.NOTION_TOKEN || env.NOTION_SECRET || '';
}

function isRetryable(status, code) {
  return status === 429 || status === 500 || status === 502 || status === 503 || code === 'rate_limited';
}

/** 带重试的 Notion 请求：429/5xx 最多 3 次，退避 500ms * 尝试次数（与原 withRetry 一致） */
export async function notionFetch(env, path, { method = 'GET', body, token } = {}) {
  const auth = token || notionToken(env);
  if (!auth) throw new Error('NOTION_TOKEN 或 NOTION_SECRET 未配置');

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${NOTION_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${auth}`,
          'Content-Type': 'application/json',
          'Notion-Version': NOTION_VERSION,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(`Notion ${method} ${path} 失败 ${response.status}: ${data.message || data.code || ''}`.trim());
        error.status = response.status;
        error.code = data.code;
        throw error;
      }
      return data;
    } catch (error) {
      lastError = error;
      if (!isRetryable(error.status, error.code) || attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw lastError;
}

export function getFirstDataSourceId(database) {
  return database?.data_sources?.[0]?.id ?? null;
}

// isolate 内缓存，避免每次请求都 retrieve 数据库；冷启动后重新解析。
const dataSourceCache = new Map();

/**
 * 解析「订阅名单」「发送记录」这类按标题自动创建的库的 data source id。
 * 顺序：isolate 缓存 → BLOG_STATE KV 缓存 → 配置的 database id 反查 →
 * 按标题 search 找回 → 在父页面下创建。
 * 与原实现的两点差异（都是防重复建库）：多了 KV 缓存跨 isolate 共享，
 * 且创建前先按标题查找（原实现只在创建失败后才查找）。
 */
export async function ensureNamedDataSource(env, { kvKey, configuredDatabaseId, title, initialProperties }) {
  if (dataSourceCache.has(kvKey)) return dataSourceCache.get(kvKey);

  if (env.BLOG_STATE) {
    const cached = await env.BLOG_STATE.get(kvKey).catch(() => null);
    if (cached) {
      dataSourceCache.set(kvKey, cached);
      return cached;
    }
  }

  let dataSourceId = null;
  if (configuredDatabaseId) {
    const database = await notionFetch(env, `/databases/${configuredDatabaseId}`);
    dataSourceId = getFirstDataSourceId(database);
    if (!dataSourceId) throw new Error(`数据库 ${title} 没有可用的 data source`);
  } else {
    const parentPageId = env.NOTION_SUBSCRIBERS_PARENT_PAGE_ID;
    if (!parentPageId) {
      throw new Error(`${title} 库未配置：需要对应的 DATABASE_ID 或 NOTION_SUBSCRIBERS_PARENT_PAGE_ID`);
    }
    dataSourceId = await findDataSourceByTitle(env, title);
    if (!dataSourceId) {
      const database = await notionFetch(env, '/databases', {
        method: 'POST',
        body: {
          parent: { type: 'page_id', page_id: parentPageId },
          title: [{ type: 'text', text: { content: title } }],
          initial_data_source: { properties: initialProperties },
        },
      });
      dataSourceId = getFirstDataSourceId(database);
      if (!dataSourceId) throw new Error(`创建${title}数据库成功但未返回 data source id`);
      console.log(`[notion] 已创建${title}数据库`, dataSourceId);
    }
  }

  dataSourceCache.set(kvKey, dataSourceId);
  if (env.BLOG_STATE) await env.BLOG_STATE.put(kvKey, dataSourceId).catch(() => {});
  return dataSourceId;
}

async function findDataSourceByTitle(env, title) {
  const response = await notionFetch(env, '/search', {
    method: 'POST',
    body: { filter: { property: 'object', value: 'data_source' }, query: title, page_size: 10 },
  });
  const found = (response.results || []).find((result) =>
    (result.title || []).some((text) => text.plain_text === title),
  );
  return found?.id ?? null;
}

export function queryDataSource(env, dataSourceId, body, token) {
  return notionFetch(env, `/data_sources/${dataSourceId}/query`, { method: 'POST', body, token });
}

/** 博客库 data source id：优先 NOTION_DATA_SOURCE_ID，否则由 NOTION_DATABASE_ID 反查 */
export async function resolveBlogDataSourceId(env) {
  if (env.NOTION_DATA_SOURCE_ID) return env.NOTION_DATA_SOURCE_ID;
  if (dataSourceCache.has('blog')) return dataSourceCache.get('blog');
  if (!env.NOTION_DATABASE_ID) return null;
  const database = await notionFetch(env, `/databases/${env.NOTION_DATABASE_ID}`);
  const dataSourceId = getFirstDataSourceId(database);
  if (!dataSourceId) throw new Error('博客数据库没有可用的 data source');
  dataSourceCache.set('blog', dataSourceId);
  return dataSourceId;
}

export function plainText(richTextArray) {
  return (richTextArray || []).map((item) => item.plain_text || '').join('');
}
