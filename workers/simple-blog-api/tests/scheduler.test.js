/**
 * [INPUT]: 内存 KV、模拟的 Notion 数据和构建响应。
 * [OUTPUT]: 调度、发布边界与防抖回归结果。
 * [POS]: Worker 调度测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EDIT_DAILY_LIMIT,
  PUBLISH_DAILY_LIMIT,
  dispatchBuildIfDirty,
  flushBuildNow,
  getBuildStatus,
  markDirty,
  pauseAutoBuild,
  pollBlogChanges,
  readDirtyState,
  shanghaiDateKey,
} from '../src/scheduler.js';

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

function makePage({ id, slug, editedAt, published = true, publishedDate = '2026-12-20', archived = false }) {
  return {
    id,
    archived,
    in_trash: false,
    last_edited_time: editedAt,
    properties: {
      Slug: { rich_text: [{ plain_text: slug }] },
      Published: { checkbox: published },
      Status: { select: { name: published ? '✅ Published' : '📝 Draft' } },
      'Published Date': publishedDate ? { date: { start: publishedDate } } : { date: null },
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

test('shanghaiDateKey 按 UTC+8 切分自然日', () => {
  assert.equal(shanghaiDateKey(new Date('2026-12-23T15:59:59Z')), '2026-12-23');
  assert.equal(shanghaiDateKey(new Date('2026-12-23T16:00:00Z')), '2026-12-24');
});

test('尾部静默防抖：连续 40 分钟批量改老文章，中途 0 次构建，停手满 18 分钟后合并建 1 次', async () => {
  const kv = createMockKV();
  let deployCalls = 0;
  const env = {
    BLOG_STATE: kv,
    PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook',
  };

  await withMockFetch(
    async (url) => {
      assert.equal(url, 'https://deploy.example/hook');
      deployCalls += 1;
      return new Response('ok', { status: 200 });
    },
    async () => {
      // 18:00 到 18:40 每 8 分钟改一次老文章
      for (let min = 0; min <= 40; min += 8) {
        const t = new Date(Date.parse('2026-12-24T10:00:00Z') + min * 60_000);
        await markDirty(env, 'notion-webhook:edit', { min }, { priority: 'edit', now: t });
        const r = await dispatchBuildIfDirty(env, new Date(t.getTime() + 4 * 60_000));
        assert.equal(r.triggered, undefined, `min=${min} 不应提前构建`);
      }
      assert.equal(deployCalls, 0);

      // 停手后第 17 分钟仍不建
      const r17 = await dispatchBuildIfDirty(env, new Date(Date.parse('2026-12-24T10:40:00Z') + 17 * 60_000));
      assert.equal(r17.skipped, 'quiet-window-edit');
      assert.equal(deployCalls, 0);

      // 停手满 18 分钟，合并触发唯一 1 次构建
      const r18 = await dispatchBuildIfDirty(env, new Date(Date.parse('2026-12-24T10:40:00Z') + 18 * 60_000));
      assert.equal(r18.triggered, true);
      assert.equal(r18.count, 1);
      assert.equal(deployCalls, 1);
      assert.equal(await readDirtyState(env), null);
    },
  );
});

test('最长等待兜底：连续编辑超过 60 分钟强制合并触发 1 次', async () => {
  const kv = createMockKV();
  let deployCalls = 0;
  const env = { BLOG_STATE: kv, PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook' };

  await withMockFetch(
    async () => {
      deployCalls += 1;
      return new Response('ok', { status: 200 });
    },
    async () => {
      const t0 = Date.parse('2026-12-24T10:00:00Z');
      await markDirty(env, 'poll-edit', null, { priority: 'edit', now: new Date(t0) });
      // 第 55 分钟又有一次新编辑，距离 dirtyAt 仅 5 分钟，但第 60 分钟触发最长等待兜底
      await markDirty(env, 'poll-edit', null, { priority: 'edit', now: new Date(t0 + 55 * 60_000) });
      const r58 = await dispatchBuildIfDirty(env, new Date(t0 + 58 * 60_000));
      assert.equal(r58.skipped, 'quiet-window-edit');

      const r60 = await dispatchBuildIfDirty(env, new Date(t0 + 60 * 60_000));
      assert.equal(r60.triggered, true);
      assert.equal(deployCalls, 1);
    },
  );
});

test('双语新文章先后发布（间隔 2 分钟）走 6 分钟快通道合并成 1 次构建', async () => {
  const kv = createMockKV();
  let deployCalls = 0;
  const env = { BLOG_STATE: kv, PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook' };

  await withMockFetch(
    async () => {
      deployCalls += 1;
      return new Response('ok', { status: 200 });
    },
    async () => {
      const t0 = Date.parse('2026-12-24T12:00:00Z');
      await markDirty(env, 'notion-webhook:new-post', { lang: 'zh' }, { priority: 'publish', now: new Date(t0) });
      await markDirty(env, 'notion-webhook:new-post', { lang: 'en' }, { priority: 'publish', now: new Date(t0 + 2 * 60_000) });

      // 距英文版勾选仅 5 分钟：继续等
      const r5 = await dispatchBuildIfDirty(env, new Date(t0 + 7 * 60_000));
      assert.equal(r5.skipped, 'quiet-window-publish');
      assert.equal(deployCalls, 0);

      // 距英文版勾选满 6 分钟：立刻合并发 1 次
      const r6 = await dispatchBuildIfDirty(env, new Date(t0 + 8 * 60_000));
      assert.equal(r6.triggered, true);
      assert.equal(r6.priority, 'publish');
      assert.equal(deployCalls, 1);
    },
  );
});

test('轮询无变化时严格 0 次 KV 写操作，且精准区分新发/老文编辑/未来定时文章', async () => {
  const kv = createMockKV();
  const env = {
    BLOG_STATE: kv,
    NOTION_TOKEN: 'secret-token',
    NOTION_DATA_SOURCE_ID: 'ds-blog-1',
    PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook',
  };

  let mockPages = [
    makePage({ id: '1111', slug: 'post-a', editedAt: '2026-12-23T10:00:00.000Z' }),
    makePage({ id: '2222', slug: 'future-post', editedAt: '2026-12-23T11:00:00.000Z', publishedDate: '2026-12-25T09:00:00+08:00' }),
  ];

  await withMockFetch(
    async () => new Response(JSON.stringify({ results: mockPages, has_more: false }), { status: 200 }),
    async () => {
      const t1 = new Date('2026-12-24T04:00:00Z');
      // 首次建立基线，不标脏
      const p1 = await pollBlogChanges(env, t1);
      assert.deepEqual(p1.reasons, []);
      assert.equal(p1.publishedCount, 1);
      assert.equal(await readDirtyState(env), null);

      // 第二轮无任何变化：必须 0 次 KV put 且 0 次 KV delete！
      kv.resetOps();
      const p2 = await pollBlogChanges(env, new Date('2026-12-24T04:05:00Z'));
      assert.deepEqual(p2.reasons, []);
      assert.equal(kv.ops.puts, 0, '无变更轮询禁止写 KV');
      assert.equal(kv.ops.deletes, 0, '无变更轮询禁止删 KV');

      // 修改未来定时文章（尚未到点）的正文：也不触发构建且 0 脏标记
      mockPages[1] = makePage({
        id: '2222',
        slug: 'future-post',
        editedAt: '2026-12-24T04:08:00.000Z',
        publishedDate: '2026-12-25T09:00:00+08:00',
      });
      kv.resetOps();
      const pFutureEdit = await pollBlogChanges(env, new Date('2026-12-24T04:10:00Z'));
      assert.deepEqual(pFutureEdit.reasons, []);
      assert.equal(kv.ops.puts, 0);
      assert.equal(await readDirtyState(env), null);

      // 编辑已发布老文章 post-a：识别为 edit（18 分钟防抖）
      mockPages[0] = makePage({ id: '1111', slug: 'post-a', editedAt: '2026-12-24T04:12:00.000Z' });
      const pEdit = await pollBlogChanges(env, new Date('2026-12-24T04:15:00Z'));
      assert.deepEqual(pEdit.reasons, ['poll-edit']);
      assert.equal(pEdit.priority, 'edit');
      const dEdit = await readDirtyState(env);
      assert.equal(dEdit.priority, 'edit');
      // dirtyAt 应采用事件真实编辑时间，不被轮询时刻往后推
      assert.equal(dEdit.dirtyAt, '2026-12-24T04:12:00.000Z');

      // 新增一篇已发布文章 post-b：立刻升级为 publish（6 分钟快通道）
      mockPages.push(makePage({ id: '3333', slug: 'post-b', editedAt: '2026-12-24T04:18:00.000Z', publishedDate: '2026-12-24T12:18:00+08:00' }));
      const pNew = await pollBlogChanges(env, new Date('2026-12-24T04:20:00Z'));
      assert.deepEqual(pNew.reasons, ['new-post']);
      assert.equal(pNew.priority, 'publish');
      const dNew = await readDirtyState(env);
      assert.equal(dNew.priority, 'publish');
    },
  );
});

test('批改维护锁（build-pause）+ 收尾立刻建（build-flush）同步基线不二次触发', async () => {
  const kv = createMockKV();
  let deployCalls = 0;
  const env = {
    BLOG_STATE: kv,
    NOTION_TOKEN: 'secret-token',
    NOTION_DATA_SOURCE_ID: 'ds-blog-1',
    PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook',
  };

  let mockPages = [makePage({ id: '1111', slug: 'post-a', editedAt: '2026-12-24T01:00:00.000Z' })];

  await withMockFetch(
    async (url) => {
      if (url === 'https://deploy.example/hook') {
        deployCalls += 1;
        return new Response('ok', { status: 200 });
      }
      return new Response(JSON.stringify({ results: mockPages, has_more: false }), { status: 200 });
    },
    async () => {
      const t0 = new Date('2026-12-24T05:00:00Z');
      await pollBlogChanges(env, t0);

      // 1. 开启 2 小时维护暂停
      const pauseRes = await pauseAutoBuild(env, { minutes: 120, reason: 'batch-canonical' }, t0);
      assert.equal(pauseRes.paused, true);

      // 2. 期间批量改老文章，即使过了 30 分钟也不自动构建
      mockPages[0] = makePage({ id: '1111', slug: 'post-a', editedAt: '2026-12-24T05:02:00.000Z' });
      await pollBlogChanges(env, new Date('2026-12-24T05:05:00Z'));
      const blocked = await dispatchBuildIfDirty(env, new Date('2026-12-24T05:35:00Z'));
      assert.equal(blocked.skipped, 'paused');
      assert.equal(deployCalls, 0);

      // 3. 刚改完最后一批（05:38），还没到 05:40 轮询就手动 flush
      mockPages[0] = makePage({ id: '1111', slug: 'post-a', editedAt: '2026-12-24T05:38:00.000Z' });
      const flushRes = await flushBuildNow(env, { reason: 'canonical-done' }, new Date('2026-12-24T05:39:00Z'));
      assert.equal(flushRes.ok, true);
      assert.equal(flushRes.triggered, true);
      assert.equal(flushRes.pauseCleared, true);
      assert.equal(deployCalls, 1);

      // 4. 下一轮 05:40 Cron 轮询不应再误判 05:38 的修改为新脏变更
      const afterPoll = await pollBlogChanges(env, new Date('2026-12-24T05:40:00Z'));
      assert.deepEqual(afterPoll.reasons, []);
      assert.equal(await readDirtyState(env), null);
    },
  );
});

test('分层每日限额：老文编辑满 6 次被拦截，新文章发布仍可放行至 12 次', async () => {
  const bjDate = shanghaiDateKey(new Date('2026-12-24T08:00:00Z'));
  const kv = createMockKV({
    [`build_count:bj:${bjDate}`]: String(EDIT_DAILY_LIMIT),
  });
  let deployCalls = 0;
  const env = { BLOG_STATE: kv, PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook' };

  await withMockFetch(
    async () => {
      deployCalls += 1;
      return new Response('ok', { status: 200 });
    },
    async () => {
      const t0 = new Date('2026-12-24T08:00:00Z');
      await markDirty(env, 'poll-edit', null, { priority: 'edit', now: t0 });
      const rEdit = await dispatchBuildIfDirty(env, new Date(t0.getTime() + 20 * 60_000));
      assert.equal(rEdit.skipped, 'daily-limit');
      assert.equal(deployCalls, 0);

      // 同日晚上发新文章：突破普通编辑 6 次限额，放行构建！
      await markDirty(env, 'new-post', null, { priority: 'publish', now: new Date(t0.getTime() + 21 * 60_000) });
      const rPub = await dispatchBuildIfDirty(env, new Date(t0.getTime() + 28 * 60_000));
      assert.equal(rPub.triggered, true);
      assert.equal(rPub.count, EDIT_DAILY_LIMIT + 1);
      assert.equal(rPub.limit, PUBLISH_DAILY_LIMIT);
      assert.equal(deployCalls, 1);

      const status = await getBuildStatus(env, new Date(t0.getTime() + 29 * 60_000));
      assert.equal(status.buildCountToday, EDIT_DAILY_LIMIT + 1);
      assert.equal(status.policy, 'trailing-debounce-v2');
    },
  );
});

test('旧 KV 键平滑升级：沿用同日 build_count、last_seen_edited 与残留 dirty_at', async () => {
  const kv = createMockKV({
    'build_count:2026-12-24': '1',
    last_seen_edited: '2026-12-23T15:16:00.000Z',
    dirty_at: '2026-12-24T02:00:00.000Z',
    dirty_reason: 'poll-edit',
  });
  const env = { BLOG_STATE: kv, PAGES_DEPLOY_HOOK_URL: 'https://deploy.example/hook' };

  const status = await getBuildStatus(env, new Date('2026-12-24T02:05:00.000Z'));
  assert.equal(status.buildCountToday, 1);
  assert.equal(status.dirty.source, 'legacy');
  assert.equal(status.dirty.priority, 'edit');

  await withMockFetch(
    async () => new Response('ok', { status: 200 }),
    async () => {
      const res = await dispatchBuildIfDirty(env, new Date('2026-12-24T02:20:00.000Z'));
      assert.equal(res.triggered, true);
      assert.equal(res.count, 2);
      assert.equal(kv.store.has('dirty_at'), false);
      assert.equal(kv.store.get('build_count:bj:2026-12-24'), '2');
    },
  );
});

test('纯日期到北京时间 19 点才触发一次发布调度', async () => {
  const env = { BLOG_STATE: createMockKV(), NOTION_TOKEN: 'mock', NOTION_DATA_SOURCE_ID: 'blog' };
  const page = makePage({ id: '1', slug: 'scheduled-article', editedAt: '2026-12-23T10:00:00Z', publishedDate: '2026-12-31' });
  await withMockFetch(async () => Response.json({ results: [page] }), async () => {
    const poll = (time) => pollBlogChanges(env, new Date(`2026-12-31T${time}+08:00`));
    assert.equal((await poll('00:00')).nextPublishAt, '2026-12-31T11:00:00.000Z');
    assert.equal((await poll('18:59:59')).publishedCount, 0);
    assert.equal(await readDirtyState(env), null);
    const due = await poll('19:00');
    assert.equal(due.publishedCount, 1);
    assert.ok(due.reasons.includes('scheduled-publish'));
    assert.equal(due.priority, 'publish');
    assert.equal(due.nextPublishAt, null);
    assert.deepEqual((await poll('19:05')).reasons, []);
  });
});
