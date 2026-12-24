// 每日 analytics 同步，平移自 src/lib/analytics-sync.mjs：
// Umami 分享接口取前一上海自然日数据，upsert 到 Notion analytics 库。
// 差异：Notion 写入改 fetch 直调；原 Sentry 上报去掉，失败只打日志。

import { notionFetch, notionToken, queryDataSource } from './notion.js';

const DEFAULT_GATEWAY = 'https://gateway-us.umami.is/api';
const TIME_ZONE = 'Asia/Shanghai';
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RICH_TEXT_LENGTH = 1_900;
const METRIC_TYPES = ['path', 'referrer', 'channel', 'country', 'device', 'browser', 'os', 'event'];

function required(value, name) {
  if (!value) throw new Error(`Missing required configuration: ${name}`);
  return value;
}

export function previousShanghaiDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const current = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const previous = new Date(Date.UTC(Number(current.year), Number(current.month) - 1, Number(current.day) - 1));
  return previous.toISOString().slice(0, 10);
}

function rangeForShanghaiDate(date) {
  const startAt = new Date(`${date}T00:00:00+08:00`).getTime();
  return { startAt, endAt: startAt + 86_400_000 };
}

async function requestJson(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`${response.status} ${response.statusText}: ${body.slice(0, 300)}`);
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
  throw lastError;
}

async function collectDailyAnalytics(env, date) {
  const gateway = (env.UMAMI_SHARE_GATEWAY || DEFAULT_GATEWAY).replace(/\/$/, '');
  const shareSlug = required(env.UMAMI_SHARE_SLUG, 'UMAMI_SHARE_SLUG');
  const websiteId = required(env.UMAMI_WEBSITE_ID || env.NEXT_PUBLIC_UMAMI_WEBSITE_ID, 'UMAMI_WEBSITE_ID');
  const range = rangeForShanghaiDate(date);

  const share = await requestJson(`${gateway}/share/${encodeURIComponent(shareSlug)}`, {
    headers: { Accept: 'application/json' },
  });
  const token = required(share.token, 'Umami share token');
  const umamiGet = (path, params) => {
    const url = new URL(`${gateway}/websites/${websiteId}/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return requestJson(url, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'x-umami-share-context': '1',
        'x-umami-share-token': token,
      },
    });
  };

  const [stats, , ...metrics] = await Promise.all([
    umamiGet('stats', range),
    umamiGet('pageviews', { ...range, unit: 'day', timezone: TIME_ZONE }),
    ...METRIC_TYPES.map((type) => umamiGet('metrics', { ...range, type, limit: 500 })),
  ]);
  const metricMap = Object.fromEntries(METRIC_TYPES.map((type, index) => [type, metrics[index]]));
  const normalize = (items, keyName) =>
    (Array.isArray(items) ? items : []).map((item) => ({ [keyName]: item.x || '', count: Number(item.y || 0) }));

  const visits = Number(stats.visits || 0);
  return {
    date,
    stats: {
      pageviews: Number(stats.pageviews || 0),
      visitors: Number(stats.visitors || 0),
      visits,
      bounces: Number(stats.bounces || 0),
      totalTimeSeconds: Number(stats.totaltime || 0),
      averageTimeSeconds: visits ? Math.round((Number(stats.totaltime || 0) / visits) * 10) / 10 : 0,
    },
    metrics: {
      pages: normalize(metricMap.path, 'path'),
      referrers: normalize(metricMap.referrer, 'source'),
    },
  };
}

function richText(value) {
  return [{ type: 'text', text: { content: String(value).slice(0, MAX_RICH_TEXT_LENGTH) } }];
}

function notionProperties(snapshot) {
  const topPages = snapshot.metrics.pages.slice(0, 5).map((item) => `${item.path || '/'} (${item.count})`).join('、');
  const primarySource = snapshot.metrics.referrers[0]?.source || '直接访问';
  return {
    Name: { title: richText(snapshot.date) },
    日期: { date: { start: snapshot.date } },
    浏览量: { number: snapshot.stats.pageviews },
    访客: { number: snapshot.stats.visitors },
    会话: { number: snapshot.stats.visits },
    跳出: { number: snapshot.stats.bounces },
    平均停留秒: { number: snapshot.stats.averageTimeSeconds },
    热门页面: { rich_text: richText(topPages || '无') },
    主要来源: { rich_text: richText(primarySource) },
    备注: { rich_text: [] },
  };
}

function propertyValue(property) {
  if (!property) return null;
  if (property.type === 'number') return property.number;
  if (property.type === 'date') return property.date?.start || null;
  if (property.type === 'title') return (property.title || []).map((item) => item.plain_text).join('') || '';
  if (property.type === 'rich_text') return (property.rich_text || []).map((item) => item.plain_text).join('') || '';
  return null;
}

function desiredValue(property) {
  if ('number' in property) return property.number;
  if ('date' in property) return property.date?.start || null;
  if ('title' in property) return property.title.map((item) => item.text.content).join('') || '';
  if ('rich_text' in property) return property.rich_text.map((item) => item.text.content).join('') || '';
  return null;
}

async function upsertAnalyticsInNotion(env, snapshot) {
  const token = required(env.NOTION_ANALYTICS_TOKEN || notionToken(env), 'NOTION_ANALYTICS_TOKEN or NOTION_TOKEN');
  const dataSourceId = required(env.NOTION_ANALYTICS_DATA_SOURCE_ID, 'NOTION_ANALYTICS_DATA_SOURCE_ID');
  const desired = notionProperties(snapshot);
  const existing = await queryDataSource(
    env,
    dataSourceId,
    { filter: { property: '日期', date: { equals: snapshot.date } }, page_size: 10 },
    token,
  );
  if ((existing.results || []).length > 1) {
    throw new Error(`Found ${existing.results.length} Notion rows for ${snapshot.date}; refusing to guess.`);
  }

  const page = existing.results?.[0];
  if (!page) {
    const created = await notionFetch(env, '/pages', {
      method: 'POST',
      token,
      body: { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties: desired },
    });
    return { status: 'created', pageId: created.id, date: snapshot.date };
  }

  const changed = Object.entries(desired).some(
    ([name, property]) => propertyValue(page.properties?.[name]) !== desiredValue(property),
  );
  if (!changed) return { status: 'unchanged', pageId: page.id, date: snapshot.date };

  await notionFetch(env, `/pages/${page.id}`, { method: 'PATCH', token, body: { properties: desired } });
  return { status: 'updated', pageId: page.id, date: snapshot.date };
}

export function analyticsConfigured(env) {
  return Boolean(
    env.UMAMI_SHARE_SLUG &&
      (env.UMAMI_WEBSITE_ID || env.NEXT_PUBLIC_UMAMI_WEBSITE_ID) &&
      env.NOTION_ANALYTICS_DATA_SOURCE_ID &&
      (env.NOTION_ANALYTICS_TOKEN || notionToken(env)),
  );
}

/** 每日 01:00 UTC 任务本体；配置不全时由调用方跳过，这里再兜底抛错说明缺项 */
export async function runAnalytics(env, { date } = {}) {
  const targetDate = date || previousShanghaiDate();
  const snapshot = await collectDailyAnalytics(env, targetDate);
  const notion = await upsertAnalyticsInNotion(env, snapshot);
  return { ok: true, notion, stats: snapshot.stats };
}
