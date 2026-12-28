/**
 * [INPUT]: 固定时间与跨年发布日期，所有请求由本地桩接管。
 * [OUTPUT]: 选稿、链接验证、期号与邮件正文断言。
 * [POS]: 真实 Worker 模块的离线回归测试，不访问外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { signSubscriberToken } from '../src/crypto-util.js';
import { digestWindow, runNewsletter } from '../src/newsletter-job.js';
import { readablePosts } from '../src/blog.js';
import { runScheduled } from '../src/scheduler.js';
import { isReleased, publishDueTime } from '../src/release.js';

const monday = new Date('2026-12-28T08:00:00+08:00');
const following = new Date('2027-01-04T08:00:00+08:00');
const scheduledSlug = 'scheduled-article';
const publishedSlug = 'published-article';
const site = 'https://lingyi.me';

function page(slug, start, type = '📝 Post') {
  return { id: slug, properties: {
    Slug: { rich_text: [{ plain_text: slug }] },
    Title: { title: [{ plain_text: slug }] },
    'Published Date': { date: { start } },
    Type: { select: { name: type } },
  } };
}

function fixture(t, pages, blocked = new Set()) {
  const kv = new Map([['sent_log_ds_id', 'log'], ['subscribers_ds_id', 'subscribers']]);
  const env = {
    BLOG_STATE: {
      async get(k) { return kv.get(k) ?? null; },
      async put(k, v) { kv.set(k, v); },
      async delete(k) { kv.delete(k); },
    },
    NOTION_TOKEN: 'mock', NOTION_DATA_SOURCE_ID: 'blog', RESEND_API_KEY: 'mock',
    NEWSLETTER_TOKEN_SECRET: 'mock', SITE_URL: site,
  };
  const outbox = [], records = [], checks = [];
  const email = 'reader@example.invalid';
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const { origin, pathname } = new URL(url);
    const data = opts.body ? JSON.parse(opts.body) : {};
    if (origin === site) {
      checks.push(pathname.slice(1));
      assert.equal(opts.redirect, 'manual');
      assert.ok(opts.signal);
      if (blocked.has(pathname.slice(1))) return new Response(null, { status: 404 });
      return new Response(`<head><link rel="canonical" href="${url}"/></head>`, { headers: { 'content-type': 'text/html' } });
    }
    if (origin === 'https://api.resend.com') {
      outbox.push(data);
      return Response.json({});
    }
    assert.equal(origin, 'https://api.notion.com');
    switch (pathname) {
      case '/v1/data_sources/blog/query': return Response.json({ results: pages });
      case '/v1/data_sources/log/query':
        return Response.json({ results: records.filter(s => s === data.filter.title.equals) });
      case '/v1/data_sources/subscribers/query':
        return Response.json({ results: [{ id: 'reader', properties: { Email: { title: [{ plain_text: email }] } } }] });
      case '/v1/pages/reader': return Response.json({ properties: { 状态: { select: { name: '待确认' } } } });
      case '/v1/pages':
        records.push(data.properties.Slug.title[0].text.content);
        return Response.json({});
      default: throw new Error('意外请求');
    }
  });
  return { env, outbox, checks, records, email, kv };
}

test('日期按北京时间 19 点，带时间按指定时区，跨年按完整自然周', () => {
  const due = Date.parse('2026-12-31T11:00:00Z');
  assert.equal(publishDueTime('2026-12-31'), due);
  assert.equal(publishDueTime('2026-12-31T00:00:00+08:00'), due - 19 * 3600000);
  assert.equal(isReleased({ publishedAt: '2026-12-31' }, due - 1), false);
  assert.equal(isReleased({ publishedAt: '2026-12-31' }, due), true);
  assert.equal(digestWindow(monday, '7').range, '12.21 - 12.27');
  assert.equal(digestWindow(following).range, '12.28 - 01.03');
  assert.equal(digestWindow(following, '3').range, '01.01 - 01.03');
});

test('还原提前发信场景，原期号去重，定时文章到下期才入选', async (t) => {
  const { env, checks, records, outbox } = fixture(t, [
    page(scheduledSlug, '2026-12-31'), page(publishedSlug, '2026-12-23T12:30:00+08:00'),
  ]);
  await runNewsletter(env, monday);
  assert.deepEqual(checks, [publishedSlug]);
  assert.match(outbox[0].subject, /上周 1 篇更新（12.21 - 12.27）/);
  assert.doesNotMatch(JSON.stringify(outbox), /scheduled-article|本周|这周/);
  assert.equal((await runNewsletter(env, monday)).skipped, 'already-sent');
  await runNewsletter(env, following);
  assert.deepEqual(checks, [publishedSlug, scheduledSlug]);
  assert.deepEqual(records, ['digest-2026-12-28', 'digest-2027-01-04']);
  assert.equal(outbox.length, 2);
  for (const part of [outbox[1].html, outbox[1].text]) {
    assert.ok(part.includes('12.28 - 01.03') && part.includes(scheduledSlug) && !part.includes(publishedSlug));
  }
});

test('周一零点计入新周期，排除公告、异常日期和失效链接，按可读篇数生成标题', async (t) => {
  const { env, outbox, checks } = fixture(t, [
    page('start', '2026-12-21T00:00:00+08:00'), page('end', '2026-12-28T00:00:00+08:00'),
    page('old', '2026-12-20T23:59:59+08:00'), page('missing', '2026-12-27T23:59:59+08:00'),
    page('bad', 'invalid'), page('notice', '2026-12-24', '📣 Announcement'),
  ], new Set(['missing']));
  const result = await runNewsletter(env, monday);
  assert.equal(result.excluded, 1);
  assert.deepEqual(checks, ['missing', 'start']);
  assert.match(outbox[0].subject, /上周 1 篇/);
  assert.doesNotMatch(outbox[0].html, /missing/);
});

test('仅未来文章时不请求链接、不投递、不记账', async (t) => {
  const { env, outbox, checks, records } = fixture(t, [page(scheduledSlug, '2026-12-31')]);
  assert.equal((await runNewsletter(env, monday)).skipped, 'no-posts');
  assert.deepEqual([outbox, checks, records], [[], [], []]);
});

test('全部链接失效时可补跑，恢复后同一周只发一次', async (t) => {
  const blocked = new Set([scheduledSlug]);
  const { env, outbox, records, kv } = fixture(t, [page(scheduledSlug, '2026-12-31')], blocked);
  const run = (minutes) => runScheduled(env, following.getTime() + minutes * 60000);
  assert.match((await run(0)).newsletter.error, /文章链接/);
  assert.equal(kv.has('newsletter_last_run'), false);
  assert.deepEqual([outbox, records], [[], []]);
  blocked.clear();
  assert.equal((await run(5)).newsletter.posts, 1);
  assert.equal((await run(10)).newsletter.skipped, 'already-ran');
  assert.equal(outbox.length, 1);
});

test('超时、跨域跳转、错误模板、非 HTML 和异常路径全部排除', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/timeout')) throw new Error('超时');
    if (url.endsWith('/redirect')) return Response.redirect('https://example.invalid/');
    if (url.endsWith('/failed')) return new Response(null, { status: 503 });
    if (url.endsWith('/json')) return Response.json({});
    return new Response('<link rel="canonical" href="/"/>', { headers: { 'content-type': 'text/html' } });
  });
  const posts = ['timeout', 'redirect', 'failed', 'json', 'home', '../api', '//example.invalid'].map(slug => ({ slug }));
  assert.deepEqual(await readablePosts(posts, site), []);
  assert.equal(calls.mock.callCount(), 5);
});

test('欢迎邮件只推荐已到期且线上可读的文章', async (t) => {
  const { env, email, outbox, checks } = fixture(t, [
    page('future', '2099-12-31'), page('missing', '2020-01-01'), page('ready', '2020-01-01'),
  ], new Set(['missing']));
  const token = await signSubscriberToken(env, email);
  const res = await worker.fetch(new Request(`${site}/api/subscribe/confirm?email=${email}&token=${token}`), env, {});
  assert.equal(res.status, 200);
  assert.deepEqual(checks, ['missing', 'ready']);
  assert.match(outbox[0].html, /\/ready/);
  assert.doesNotMatch(outbox[0].html, /missing|future/);
});
