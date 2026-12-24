import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { hmacHex } from '../src/crypto-util.js';
import { readDirtyState } from '../src/scheduler.js';

function createMockKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  const ops = { gets: 0, puts: 0, deletes: 0 };
  return {
    store,
    ops,
    resetOps() {
      ops.gets = 0;
      ops.puts = 0;
      ops.deletes = 0;
    },
    async get(key) {
      ops.gets += 1;
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      ops.puts += 1;
      store.set(key, String(value));
    },
    async delete(key) {
      ops.deletes += 1;
      store.delete(key);
    },
  };
}

function withMockFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = orig;
    });
}

async function signedWebhookRequest(payload, secret = 'wh-secret') {
  const body = JSON.stringify(payload);
  const sig = `sha256=${await hmacHex(secret, body)}`;
  return new Request('https://lingyi.me/api/notion-webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-notion-signature': sig,
    },
    body,
  });
}

test('/api/health 返回 trailing-debounce-v2 策略标识且不破坏已有字段', async () => {
  const env = { BLOG_STATE: createMockKV(), CRON_SECRET: 'c-secret' };
  const res = await worker.fetch(new Request('https://lingyi.me/api/health'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'simple-blog-api');
  assert.equal(data.schedulerPolicy, 'trailing-debounce-v2');
  assert.equal(data.configured.blogState, true);
});

test('Notion Webhook 过滤非博客库、缺 parent、非 page 事件与纯草稿页面（0 次 KV 写）', async () => {
  const kv = createMockKV({
    poll_baseline: JSON.stringify({
      lastSeenEdited: '2026-12-24T01:00:00.000Z',
      nextPublishAt: null,
      publishedEntries: ['aaaaaaaa:post-old'],
    }),
  });
  const env = {
    BLOG_STATE: kv,
    NOTION_TOKEN: 'nt-token',
    NOTION_DATABASE_ID: 'db-blog-0001',
    NOTION_WEBHOOK_SECRET: 'wh-secret',
  };

  // 1. 缺 parent 事件应被严格拦截（修复原 fail-open 漏洞）
  kv.resetOps();
  const rNoParent = await worker.fetch(
    await signedWebhookRequest({ type: 'page.properties_updated', entity: { id: 'bbbb', type: 'page' }, data: {} }),
    env,
  );
  assert.equal((await rNoParent.json()).reason, 'not-blog-page-event');
  assert.equal(kv.ops.puts, 0);

  // 2. 非 page.* 事件（如 database.schema_updated）被拦截
  const rSchema = await worker.fetch(
    await signedWebhookRequest({
      type: 'database.schema_updated',
      entity: { id: 'db-blog-0001', type: 'database' },
      data: { parent: { id: 'db-blog-0001' } },
    }),
    env,
  );
  assert.equal((await rSchema.json()).reason, 'not-blog-page-event');
  assert.equal(kv.ops.puts, 0);

  // 3. 博客库内纯草稿编辑：查页面确认未发布且不在已发布基线中 → 忽略且 0 次 KV 写
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'cccccccc',
          archived: false,
          in_trash: false,
          last_edited_time: '2026-12-24T05:00:00.000Z',
          properties: {
            Published: { checkbox: false },
            Status: { select: { name: '📝 Draft' } },
            Slug: { rich_text: [{ plain_text: 'draft-post' }] },
          },
        }),
        { status: 200 },
      ),
    async () => {
      kv.resetOps();
      const rDraft = await worker.fetch(
        await signedWebhookRequest({
          type: 'page.content_updated',
          entity: { id: 'cccccccc', type: 'page' },
          data: { parent: { database_id: 'db-blog-0001' } },
        }),
        env,
      );
      const body = await rDraft.json();
      assert.equal(body.reason, 'draft-page');
      assert.equal(kv.ops.puts, 0, '草稿编辑不应写入任何 KV');
      assert.equal(await readDirtyState(env), null);
    },
  );

  // 4. 博客库内新发布文章：命中 publish 优先级（6 分钟快通道）
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'dddddddd',
          archived: false,
          in_trash: false,
          last_edited_time: '2026-12-24T05:10:00.000Z',
          properties: {
            Published: { checkbox: true },
            Status: { select: { name: '✅ Published' } },
            Slug: { rich_text: [{ plain_text: 'new-post' }] },
            'Published Date': { date: { start: '2026-12-24' } },
          },
        }),
        { status: 200 },
      ),
    async () => {
      const rNew = await worker.fetch(
        await signedWebhookRequest({
          type: 'page.properties_updated',
          entity: { id: 'dddddddd', type: 'page' },
          data: { parent: { database_id: 'db-blog-0001' } },
        }),
        env,
      );
      const body = await rNew.json();
      assert.equal(body.priority, 'publish');
      assert.equal(body.reason, 'notion-webhook:new-post');
      const dirty = await readDirtyState(env);
      assert.equal(dirty.priority, 'publish');
    },
  );

  // 5. 未来定时发布文章编辑正文：忽略且不写 KV
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'eeeeeeee',
          archived: false,
          in_trash: false,
          last_edited_time: '2026-12-24T05:15:00.000Z',
          properties: {
            Published: { checkbox: true },
            Status: { select: { name: '✅ Published' } },
            Slug: { rich_text: [{ plain_text: 'future-post' }] },
            'Published Date': { date: { start: '2099-01-01' } },
          },
        }),
        { status: 200 },
      ),
    async () => {
      kv.resetOps();
      const rFuture = await worker.fetch(
        await signedWebhookRequest({
          type: 'page.content_updated',
          entity: { id: 'eeeeeeee', type: 'page' },
          data: { parent: { database_id: 'db-blog-0001' } },
        }),
        env,
      );
      assert.equal((await rFuture.json()).reason, 'future-scheduled-post');
      assert.equal(kv.ops.puts, 0);
    },
  );

  // 6. 已发布老文章改 Slug：即时升级 publish
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'aaaaaaaa',
          archived: false,
          in_trash: false,
          last_edited_time: '2026-12-24T05:20:00.000Z',
          properties: {
            Published: { checkbox: true },
            Status: { select: { name: '✅ Published' } },
            Slug: { rich_text: [{ plain_text: 'post-renamed' }] },
            'Published Date': { date: { start: '2026-12-20' } },
          },
        }),
        { status: 200 },
      ),
    async () => {
      const rSlug = await worker.fetch(
        await signedWebhookRequest({
          type: 'page.properties_updated',
          entity: { id: 'aaaaaaaa', type: 'page' },
          data: { parent: { database_id: 'db-blog-0001' } },
        }),
        env,
      );
      const body = await rSlug.json();
      assert.equal(body.priority, 'publish');
      assert.equal(body.reason, 'notion-webhook:slug-changed');
    },
  );

  // 7. 已发布老文章改成草稿（下线）：即时升级 publish (unpublish)
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'aaaaaaaa',
          archived: false,
          in_trash: false,
          last_edited_time: '2026-12-24T05:25:00.000Z',
          properties: {
            Published: { checkbox: false },
            Status: { select: { name: '📝 Draft' } },
            Slug: { rich_text: [{ plain_text: 'post-old' }] },
          },
        }),
        { status: 200 },
      ),
    async () => {
      const rUnpub = await worker.fetch(
        await signedWebhookRequest({
          type: 'page.properties_updated',
          entity: { id: 'aaaaaaaa', type: 'page' },
          data: { parent: { database_id: 'db-blog-0001' } },
        }),
        env,
      );
      const body = await rUnpub.json();
      assert.equal(body.priority, 'publish');
      assert.equal(body.reason, 'notion-webhook:unpublish');
    },
  );
});

test('控制接口 /api/cron/build-status、build-pause、build-flush 鉴权与完整闭环', async () => {
  const kv = createMockKV();
  let deployCount = 0;
  const env = {
    BLOG_STATE: kv,
    CRON_SECRET: 'super-secret',
    PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook',
  };

  // 未带凭据应返回 401
  const unauth = await worker.fetch(new Request('https://lingyi.me/api/cron/build-status'), env);
  assert.equal(unauth.status, 401);
  const unauthPost = await worker.fetch(new Request('https://lingyi.me/api/cron/build-pause', { method: 'POST' }), env);
  assert.equal(unauthPost.status, 401);

  const authHeaders = {
    Authorization: 'Bearer super-secret',
    'Content-Type': 'application/json',
  };

  // 1. 暂停自动构建 60 分钟
  const pauseRes = await worker.fetch(
    new Request('https://lingyi.me/api/cron/build-pause', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ minutes: 60, reason: 'batch-tags' }),
    }),
    env,
  );
  assert.equal(pauseRes.status, 200);
  const pauseData = await pauseRes.json();
  assert.equal(pauseData.paused, true);
  assert.equal(pauseData.minutes, 60);

  // 2. 查询状态可见 paused = true
  const stRes = await worker.fetch(
    new Request('https://lingyi.me/api/cron/build-status', { headers: authHeaders }),
    env,
  );
  assert.equal(stRes.status, 200);
  const stData = await stRes.json();
  assert.equal(stData.paused, true);
  assert.equal(stData.pause.reason, 'batch-tags');

  // 3. 批量修改完成，调用 build-flush 解除暂停并立刻触发 1 次构建
  await withMockFetch(
    async () => {
      deployCount += 1;
      return new Response('ok', { status: 200 });
    },
    async () => {
      const flushRes = await worker.fetch(
        new Request('https://lingyi.me/api/cron/build-flush', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ reason: 'batch-tags-done' }),
        }),
        env,
      );
      assert.equal(flushRes.status, 200);
      const flushData = await flushRes.json();
      assert.equal(flushData.ok, true);
      assert.equal(flushData.triggered, true);
      assert.equal(flushData.pauseCleared, true);
      assert.equal(deployCount, 1);
    },
  );
});
