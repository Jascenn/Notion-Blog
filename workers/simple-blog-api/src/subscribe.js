// 订阅名单逻辑，平移自 src/lib/subscribe.ts（字段名与状态值不变）。

import { ensureNamedDataSource, notionFetch, queryDataSource } from './notion.js';

export function ensureSubscribersDataSource(env) {
  return ensureNamedDataSource(env, {
    kvKey: 'subscribers_ds_id',
    configuredDatabaseId: env.NOTION_SUBSCRIBERS_DATABASE_ID,
    title: '订阅名单',
    initialProperties: {
      Email: { title: {} },
      状态: { select: { options: [{ name: '已订阅' }, { name: '已退订' }] } },
    },
  });
}

export async function listActiveSubscribers(env) {
  const dataSourceId = await ensureSubscribersDataSource(env);
  const emails = [];
  let cursor;
  do {
    const response = await queryDataSource(env, dataSourceId, {
      filter: { property: '状态', select: { equals: '已订阅' } },
      page_size: 100,
      start_cursor: cursor,
    });
    for (const page of response.results || []) {
      const email = page.properties?.Email?.title?.[0]?.plain_text;
      if (email) emails.push(email);
    }
    cursor = response.has_more ? response.next_cursor || undefined : undefined;
  } while (cursor);
  return emails;
}

export async function subscribeEmail(env, email) {
  const dataSourceId = await ensureSubscribersDataSource(env);
  const existing = await queryDataSource(env, dataSourceId, {
    filter: { property: 'Email', title: { equals: email } },
    page_size: 1,
  });
  if ((existing.results || []).length > 0) {
    const status = existing.results[0].properties?.状态?.select?.name ?? null;
    return { duplicate: true, status };
  }

  await notionFetch(env, '/pages', {
    method: 'POST',
    body: {
      parent: { type: 'data_source_id', data_source_id: dataSourceId },
      properties: {
        Email: { title: [{ text: { content: email } }] },
        // 双重确认：先落「待确认」，点击确认邮件后才进入正式名单
        状态: { select: { name: '待确认' } },
      },
    },
  });
  return { duplicate: false, status: null };
}

async function findSubscriberPageId(env, dataSourceId, email) {
  const response = await queryDataSource(env, dataSourceId, {
    filter: { property: 'Email', title: { equals: email } },
    page_size: 1,
  });
  return response.results?.[0]?.id ?? null;
}

/** 确认订阅：待确认 / 已退订 → 已订阅，返回是否发生了状态变化 */
export async function confirmSubscriber(env, email) {
  const dataSourceId = await ensureSubscribersDataSource(env);
  const pageId = await findSubscriberPageId(env, dataSourceId, email);
  if (!pageId) return false;

  const page = await notionFetch(env, `/pages/${pageId}`);
  const current = page.properties?.状态?.select?.name;
  await notionFetch(env, `/pages/${pageId}`, {
    method: 'PATCH',
    body: { properties: { 状态: { select: { name: '已订阅' } } } },
  });
  return current !== '已订阅';
}

/** 退订同步；邮箱不存在时静默忽略 */
export async function markUnsubscribed(env, email) {
  const dataSourceId = await ensureSubscribersDataSource(env);
  const pageId = await findSubscriberPageId(env, dataSourceId, email);
  if (!pageId) return false;
  await notionFetch(env, `/pages/${pageId}`, {
    method: 'PATCH',
    body: { properties: { 状态: { select: { name: '已退订' } } } },
  });
  return true;
}
