// scheduled 处理器：wrangler 只设一个 */5 * * * * 触发器，这里内部分发四件事：
// 1. 轮询兜底：全量拉取已发布文章轻量元数据，区分「新发/下线/改 Slug（publish）」与「老文编辑（edit）」
// 2. 尾部静默防抖调度（方案 A）：
//    - publish（新文章发布 / 下线 / 改 Slug / 定时发布到点）：最后一次变更后静默满 6 分钟触发
//    - edit（已发布老文章普通修改）：最后一次变更后静默满 18 分钟触发（最长等待 60 分钟兜底）
//    - 批改维护锁（build-pause）：暂停期内只累计脏标记不构建，改完后由 build-flush 一次收尾
//    - 分层限额（按北京时间自然日）：普通编辑 6 次/天，新文发布与手动 flush 12 次/天
// 3. analytics：每日 01:00 UTC 起（KV 守卫防重复，01:00-03:55 内可补跑）
// 4. newsletter：周一 00:00 UTC 起（KV 守卫 + 发送记录双重去重，00:00-03:55 内可补跑）
// 关键约束：轮询默认只读，所有状态仅在实际变化时写入 KV，且合并存储以严控 KV 免费档写额度。

import { analyticsConfigured, runAnalytics } from './analytics.js';
import { blogConfigured, publishedFilter } from './blog.js';
import { runNewsletter } from './newsletter-job.js';
import { plainText, queryDataSource, resolveBlogDataSourceId } from './notion.js';

export const PUBLISH_DEBOUNCE_MS = 6 * 60 * 1000;
export const EDIT_DEBOUNCE_MS = 18 * 60 * 1000;
export const MAX_DEBOUNCE_WAIT_MS = 60 * 60 * 1000;
export const BUILD_MIN_INTERVAL_MS = 10 * 60 * 1000;
export const EDIT_DAILY_LIMIT = 6;
export const PUBLISH_DAILY_LIMIT = 12;
export const DEFAULT_PAUSE_MINUTES = 120;
export const MAX_PAUSE_MINUTES = 720;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DIRTY_STATE_KEY = 'build_dirty';
const BASELINE_KEY = 'poll_baseline';
const PAUSE_KEY = 'build_pause';

// ---- 时间与辅助工具 ----

export function shanghaiDateKey(date = new Date()) {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

export function normalizePageId(id) {
  return String(id || '').replaceAll('-', '').toLowerCase();
}

// Published Date 可能是纯日期（按上海时区零点算到点）或带时区的时间
export function publishDueTime(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00+08:00`).getTime();
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function isPagePublished(page) {
  if (!page || page.archived || page.in_trash) return false;
  const props = page.properties || {};
  const status = props.Status?.select?.name || '';
  const published = props.Published?.checkbox === true;
  return status === '✅ Published' || published;
}

export function isFutureScheduledPage(page, now = new Date()) {
  const due = publishDueTime(page?.properties?.['Published Date']?.date?.start);
  return due !== null && due > now.getTime();
}

export function pageEntrySignature(page) {
  const id = normalizePageId(page.id);
  const slug = plainText(page.properties?.Slug?.rich_text).trim();
  return `${id}:${slug}`;
}

function safeParseJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toTimestampMs(value, fallbackMs) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value) {
    const ms = new Date(value).getTime();
    if (Number.isFinite(ms)) return ms;
  }
  return fallbackMs;
}

function mergePriority(a, b) {
  return a === 'publish' || b === 'publish' ? 'publish' : 'edit';
}

function mergeReasons(existingReasons, reason) {
  const list = Array.isArray(existingReasons) ? [...existingReasons] : [];
  for (const part of String(reason || '').split('+').map((s) => s.trim()).filter(Boolean)) {
    if (!list.includes(part)) list.push(part);
  }
  return list.slice(-10);
}

// ---- KV 状态读写（兼容旧键并最小化写入） ----

export async function readDirtyState(env) {
  if (!env.BLOG_STATE) return null;
  const raw = await env.BLOG_STATE.get(DIRTY_STATE_KEY);
  const parsed = safeParseJson(raw);
  if (parsed && parsed.dirtyAt) {
    return {
      source: 'v2',
      dirtyAt: parsed.dirtyAt,
      dirtySince: parsed.dirtySince || parsed.dirtyAt,
      priority: parsed.priority === 'publish' ? 'publish' : 'edit',
      reasons: Array.isArray(parsed.reasons) ? parsed.reasons : [],
      lastEvent: parsed.lastEvent || null,
    };
  }
  // 兼容升级窗口内残留的旧版 dirty_at 键
  const legacyDirtyAt = await env.BLOG_STATE.get('dirty_at');
  if (!legacyDirtyAt) return null;
  const legacyReason = (await env.BLOG_STATE.get('dirty_reason')) || 'legacy-dirty';
  const priority = legacyReason.includes('scheduled-publish') || legacyReason.includes('new-post') ? 'publish' : 'edit';
  return {
    source: 'legacy',
    dirtyAt: legacyDirtyAt,
    dirtySince: legacyDirtyAt,
    priority,
    reasons: mergeReasons([], legacyReason),
    lastEvent: null,
  };
}

async function clearDirtyState(env, expectedDirtyAt, source) {
  if (!env.BLOG_STATE) return false;
  const current = await readDirtyState(env);
  if (!current || (expectedDirtyAt && current.dirtyAt !== expectedDirtyAt)) {
    return false;
  }
  if (current.source === 'v2' || source === 'v2') {
    await env.BLOG_STATE.delete(DIRTY_STATE_KEY);
  }
  if (current.source === 'legacy' || source === 'legacy') {
    await env.BLOG_STATE.delete('dirty_at');
    await env.BLOG_STATE.delete('dirty_reason');
  }
  return true;
}

export async function readPollBaseline(env) {
  if (!env.BLOG_STATE) return null;
  const raw = await env.BLOG_STATE.get(BASELINE_KEY);
  const parsed = safeParseJson(raw);
  if (parsed) {
    return {
      source: 'v2',
      lastSeenEdited: parsed.lastSeenEdited || null,
      nextPublishAt: parsed.nextPublishAt ?? null,
      publishedEntries: Array.isArray(parsed.publishedEntries) ? parsed.publishedEntries : null,
    };
  }
  const [legacySeen, legacyNext] = await Promise.all([
    env.BLOG_STATE.get('last_seen_edited'),
    env.BLOG_STATE.get('next_publish_at'),
  ]);
  if (!legacySeen && !legacyNext) return null;
  return {
    source: 'legacy',
    lastSeenEdited: legacySeen || null,
    nextPublishAt: legacyNext ? Number(legacyNext) : null,
    publishedEntries: null,
  };
}

export async function lookupPublishedBaseline(env, pageId) {
  const baseline = await readPollBaseline(env);
  if (!baseline?.publishedEntries) return null;
  const target = normalizePageId(pageId);
  const entry = baseline.publishedEntries.find((item) => item.startsWith(`${target}:`)) || null;
  return { found: Boolean(entry), entry };
}

export async function readPauseState(env, now = new Date()) {
  if (!env.BLOG_STATE) return null;
  const raw = await env.BLOG_STATE.get(PAUSE_KEY);
  const parsed = safeParseJson(raw);
  if (!parsed || !parsed.until) return null;
  const untilMs = new Date(parsed.until).getTime();
  if (!Number.isFinite(untilMs) || untilMs <= now.getTime()) return null;
  return {
    paused: true,
    until: parsed.until,
    reason: parsed.reason || 'batch-edit',
    createdAt: parsed.createdAt || null,
  };
}

async function readDailyCount(env, bjDate) {
  const key = `build_count:bj:${bjDate}`;
  const v2 = await env.BLOG_STATE.get(key);
  if (v2 !== null) return { key, count: Number(v2) || 0 };
  // 平滑承接同日旧 UTC 键计数，避免上线当天计数归零
  const legacy = await env.BLOG_STATE.get(`build_count:${bjDate}`);
  return { key, count: Number(legacy) || 0 };
}

// ---- 脏标记写入（尾部静默防抖核心） ----

export async function markDirty(env, reason, summary, options = {}) {
  if (!env.BLOG_STATE) {
    console.warn('[scheduler] BLOG_STATE 未绑定，脏标记无法写入', reason);
    return { written: false, skipped: 'no-kv' };
  }
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const priority = options.priority === 'publish' ? 'publish' : 'edit';
  const eventMs = Math.min(nowMs, toTimestampMs(options.eventAt, nowMs));
  const eventIso = new Date(eventMs).toISOString();

  const existing = await readDirtyState(env);
  if (existing && existing.source === 'v2') {
    const existingDirtyMs = toTimestampMs(existing.dirtyAt, 0);
    const nextPriority = mergePriority(existing.priority, priority);
    const nextReasons = mergeReasons(existing.reasons, reason);
    const nextDirtyAt = eventMs > existingDirtyMs ? eventIso : existing.dirtyAt;

    // 幂等防抖：时间未推进、优先级未升级且原因已记录，直接跳过 KV 写入
    if (
      nextDirtyAt === existing.dirtyAt &&
      nextPriority === existing.priority &&
      nextReasons.length === existing.reasons.length
    ) {
      return { written: false, unchanged: true, state: existing };
    }

    const updated = {
      dirtyAt: nextDirtyAt,
      dirtySince: existing.dirtySince || existing.dirtyAt,
      priority: nextPriority,
      reasons: nextReasons,
      lastEvent: summary || existing.lastEvent || null,
    };
    await env.BLOG_STATE.put(DIRTY_STATE_KEY, JSON.stringify(updated));
    console.log('[scheduler] 已更新 dirty', updated.priority, reason, updated.dirtyAt);
    return { written: true, state: updated };
  }

  const dirtySince = existing?.dirtySince || eventIso;
  const dirtyAt = existing && toTimestampMs(existing.dirtyAt, 0) > eventMs ? existing.dirtyAt : eventIso;
  const created = {
    dirtyAt,
    dirtySince,
    priority: existing ? mergePriority(existing.priority, priority) : priority,
    reasons: mergeReasons(existing?.reasons, reason),
    lastEvent: summary || null,
  };
  await env.BLOG_STATE.put(DIRTY_STATE_KEY, JSON.stringify(created));
  if (existing?.source === 'legacy') {
    await env.BLOG_STATE.delete('dirty_at');
    await env.BLOG_STATE.delete('dirty_reason');
  }
  console.log('[scheduler] 已标记 dirty', created.priority, reason, created.dirtyAt);
  return { written: true, state: created };
}

// ---- 轮询兜底（全量轻量元数据扫描，精准区分新发/下线 vs 老文编辑） ----

async function fetchAllPublishedPages(env, dataSourceId) {
  const pages = [];
  let cursor;
  // 博客文章数量级百篇以内，通常 1 次查询即可拉全；最多翻 5 页兜底防超限
  for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
    const body = {
      filter: publishedFilter(),
      sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
      page_size: 100,
    };
    if (cursor) body.start_cursor = cursor;
    const response = await queryDataSource(env, dataSourceId, body);
    if (Array.isArray(response.results)) pages.push(...response.results);
    if (!response.has_more || !response.next_cursor) break;
    cursor = response.next_cursor;
  }
  return pages;
}

function sameStringList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * 轮询兜底：
 * - 单次拉取全部已发布文章元数据（同时得到 latestEditedTime、nextPublishAt 与已发布集合）
 * - 精准区分：
 *   1. 新增已发布文章 / 取消发布文章 / 修改 Slug → priority: 'publish'（6 分钟静默）
 *   2. 定时发布到点 → priority: 'publish'（6 分钟静默）
 *   3. 已发布文章集合不变但 last_edited_time 变新 → priority: 'edit'（18 分钟静默）
 * - 仅在基线确实变化时写 1 次 poll_baseline，无变化时 0 次 KV 写操作。
 */
export async function pollBlogChanges(env, now = new Date(), { updateBaselineOnly = false } = {}) {
  if (!env.BLOG_STATE || !blogConfigured(env)) return { skipped: '博客库或 BLOG_STATE 未配置' };
  const dataSourceId = await resolveBlogDataSourceId(env);
  if (!dataSourceId) return { skipped: '博客库 data source 未解析' };

  const pages = await fetchAllPublishedPages(env, dataSourceId);
  const nowMs = now.getTime();

  let latestEditedTime = null;
  let nextPublishAt = null;
  const visibleEntries = [];

  for (const page of pages) {
    if (page.archived || page.in_trash) continue;
    const due = publishDueTime(page.properties?.['Published Date']?.date?.start);
    if (due !== null && due > nowMs) {
      if (nextPublishAt === null || due < nextPublishAt) nextPublishAt = due;
      continue;
    }
    const edited = page.last_edited_time || null;
    if (edited && (!latestEditedTime || edited > latestEditedTime)) {
      latestEditedTime = edited;
    }
    visibleEntries.push(pageEntrySignature(page));
  }
  visibleEntries.sort();

  const [baseline, lastBuildAt] = await Promise.all([
    readPollBaseline(env),
    env.BLOG_STATE.get('last_build_at'),
  ]);

  const seenEdited = baseline?.lastSeenEdited || null;
  const storedNextPublish = baseline?.nextPublishAt ?? null;
  const prevEntries = baseline?.publishedEntries || null;

  const reasons = [];
  let priority = 'edit';
  let eventAt = latestEditedTime || now.toISOString();

  if (!updateBaselineOnly && baseline) {
    if (prevEntries !== null) {
      const prevSet = new Set(prevEntries);
      const currSet = new Set(visibleEntries);
      const added = visibleEntries.filter((e) => !prevSet.has(e));
      const removed = prevEntries.filter((e) => !currSet.has(e));
      if (added.length > 0) {
        reasons.push('new-post');
        priority = 'publish';
      }
      if (removed.length > 0) {
        reasons.push('unpublish');
        priority = 'publish';
        eventAt = now.toISOString();
      }
    }

    if (storedNextPublish) {
      const due = Number(storedNextPublish);
      const lastBuild = lastBuildAt ? new Date(lastBuildAt).getTime() : 0;
      if (Number.isFinite(due) && nowMs >= due && due > lastBuild) {
        reasons.push('scheduled-publish');
        priority = 'publish';
        eventAt = now.toISOString();
      }
    }

    if (reasons.length === 0 && seenEdited && latestEditedTime && latestEditedTime > seenEdited) {
      reasons.push('poll-edit');
    }
  }

  // 严格最小化 KV 写操作：仅当基线字段真正变化（或首次从旧键迁移）时才写 1 次
  const baselineChanged =
    !baseline ||
    baseline.source !== 'v2' ||
    latestEditedTime !== seenEdited ||
    nextPublishAt !== storedNextPublish ||
    !sameStringList(visibleEntries, prevEntries);

  if (baselineChanged) {
    const nextBaseline = {
      lastSeenEdited: latestEditedTime,
      nextPublishAt,
      publishedEntries: visibleEntries,
    };
    await env.BLOG_STATE.put(BASELINE_KEY, JSON.stringify(nextBaseline));
  }

  if (!updateBaselineOnly && reasons.length > 0) {
    await markDirty(
      env,
      reasons.join('+'),
      {
        latestEditedTime,
        publishedCount: visibleEntries.length,
        at: now.toISOString(),
      },
      { priority, eventAt, now },
    );
  }

  return {
    latestEditedTime,
    nextPublishAt: nextPublishAt ? new Date(nextPublishAt).toISOString() : null,
    publishedCount: visibleEntries.length,
    priority: reasons.length > 0 ? priority : null,
    reasons,
  };
}

// ---- 构建执行与尾部静默防抖调度 ----

function requiredQuietWindowMs(priority) {
  return priority === 'publish' ? PUBLISH_DEBOUNCE_MS : EDIT_DEBOUNCE_MS;
}

function dailyLimitForPriority(priority) {
  return priority === 'publish' ? PUBLISH_DAILY_LIMIT : EDIT_DAILY_LIMIT;
}

async function triggerPagesDeploy(env, now, { dirtyState = null, reason = 'auto', bypassLimit = false, priority = 'edit' } = {}) {
  if (!env.PAGES_DEPLOY_HOOK_URL) {
    console.log('[scheduler] PAGES_DEPLOY_HOOK_URL 未配置，跳过构建');
    return { skipped: 'deploy-hook-not-configured' };
  }

  const bjDate = shanghaiDateKey(now);
  const { key: countKey, count } = await readDailyCount(env, bjDate);
  const limit = dailyLimitForPriority(priority);
  if (!bypassLimit && count >= limit) {
    console.log('[scheduler] 当日构建已达上限', { bjDate, count, limit, priority });
    return { skipped: 'daily-limit', bjDate, count, limit, priority };
  }

  const response = await fetch(env.PAGES_DEPLOY_HOOK_URL, { method: 'POST' });
  if (!response.ok) {
    console.error('[scheduler] deploy hook 调用失败', response.status, '保留脏标记下个周期重试');
    return { skipped: 'hook-failed', status: response.status };
  }

  if (dirtyState) {
    await clearDirtyState(env, dirtyState.dirtyAt, dirtyState.source);
  }
  await env.BLOG_STATE.put('last_build_at', now.toISOString());
  await env.BLOG_STATE.put(countKey, String(count + 1), { expirationTtl: 3 * 86400 });
  console.log('[scheduler] 已触发 Pages 构建', { bjDate, count: count + 1, priority, reason });
  return {
    triggered: true,
    bjDate,
    count: count + 1,
    limit,
    priority,
    reason,
    dirtyAt: dirtyState?.dirtyAt || null,
  };
}

export async function dispatchBuildIfDirty(env, now = new Date()) {
  if (!env.BLOG_STATE) return { skipped: 'BLOG_STATE 未绑定' };
  const dirty = await readDirtyState(env);
  if (!dirty) return { skipped: 'not-dirty' };

  const pause = await readPauseState(env, now);
  if (pause) {
    return { skipped: 'paused', pauseUntil: pause.until, pauseReason: pause.reason, dirty };
  }

  if (!env.PAGES_DEPLOY_HOOK_URL) {
    console.log('[scheduler] dirty 但 PAGES_DEPLOY_HOOK_URL 未配置，保留脏标记等待配置');
    return { skipped: 'deploy-hook-not-configured', dirty };
  }

  const nowMs = now.getTime();
  const lastBuildAt = await env.BLOG_STATE.get('last_build_at');
  if (lastBuildAt && nowMs - new Date(lastBuildAt).getTime() < BUILD_MIN_INTERVAL_MS) {
    return { skipped: 'min-interval-10min', dirty, lastBuildAt };
  }

  // 尾部静默防抖：距最后一次变更必须静默满 quietMs，除非距首次变脏已满最长兜底等待时间
  const quietMs = requiredQuietWindowMs(dirty.priority);
  const quietElapsedMs = nowMs - toTimestampMs(dirty.dirtyAt, nowMs);
  const totalWaitMs = nowMs - toTimestampMs(dirty.dirtySince, nowMs);
  if (quietElapsedMs < quietMs && totalWaitMs < MAX_DEBOUNCE_WAIT_MS) {
    const remainingSec = Math.ceil((quietMs - quietElapsedMs) / 1000);
    return {
      skipped: `quiet-window-${dirty.priority}`,
      remainingSec,
      dirty,
    };
  }

  return triggerPagesDeploy(env, now, {
    dirtyState: dirty,
    reason: dirty.reasons.join('+') || 'auto',
    priority: dirty.priority,
  });
}

// ---- 手动批改控制：暂停 / 收尾立刻构建 / 状态查询 ----

export async function pauseAutoBuild(env, { minutes = DEFAULT_PAUSE_MINUTES, reason = 'batch-edit', resume = false } = {}, now = new Date()) {
  if (!env.BLOG_STATE) return { ok: false, error: 'BLOG_STATE 未绑定' };
  if (resume || minutes <= 0) {
    const existing = await env.BLOG_STATE.get(PAUSE_KEY);
    if (existing) await env.BLOG_STATE.delete(PAUSE_KEY);
    return { ok: true, paused: false, resumed: true };
  }
  const clampedMinutes = Math.min(Math.max(Math.round(Number(minutes) || DEFAULT_PAUSE_MINUTES), 5), MAX_PAUSE_MINUTES);
  const ttlSeconds = clampedMinutes * 60;
  const until = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  const payload = {
    until,
    reason: String(reason || 'batch-edit').slice(0, 120),
    createdAt: now.toISOString(),
  };
  await env.BLOG_STATE.put(PAUSE_KEY, JSON.stringify(payload), { expirationTtl: ttlSeconds });
  console.log('[scheduler] 已暂停自动构建', payload);
  return { ok: true, paused: true, ...payload, minutes: clampedMinutes };
}

export async function flushBuildNow(env, { force = true, reason = 'manual-flush', bypassLimit = false } = {}, now = new Date()) {
  if (!env.BLOG_STATE) return { ok: false, error: 'BLOG_STATE 未绑定' };

  // 先解除暂停锁（如存在）
  const existingPause = await env.BLOG_STATE.get(PAUSE_KEY);
  if (existingPause) await env.BLOG_STATE.delete(PAUSE_KEY);

  // 先静默刷新一次轮询基线，防止刚才批改完手动 flush 后，下一轮 5 分钟 Cron 又误判旧编辑重新标脏
  let baselineSync = null;
  try {
    baselineSync = await pollBlogChanges(env, now, { updateBaselineOnly: true });
  } catch (error) {
    console.warn('[scheduler] flush 前同步基线失败，继续执行构建', error);
  }

  const dirty = await readDirtyState(env);
  if (!dirty && !force) {
    return { ok: true, skipped: 'not-dirty', pauseCleared: Boolean(existingPause), baselineSync };
  }

  const result = await triggerPagesDeploy(env, now, {
    dirtyState: dirty,
    reason,
    bypassLimit,
    priority: 'publish',
  });
  return {
    ok: Boolean(result.triggered),
    pauseCleared: Boolean(existingPause),
    baselineSync,
    ...result,
  };
}

export async function getBuildStatus(env, now = new Date()) {
  if (!env.BLOG_STATE) return { ok: false, error: 'BLOG_STATE 未绑定' };
  const bjDate = shanghaiDateKey(now);
  const [dirty, pause, baseline, lastBuildAt, daily] = await Promise.all([
    readDirtyState(env),
    readPauseState(env, now),
    readPollBaseline(env),
    env.BLOG_STATE.get('last_build_at'),
    readDailyCount(env, bjDate),
  ]);

  let nextEligibleAt = null;
  if (dirty && !pause) {
    const quietTarget = toTimestampMs(dirty.dirtyAt, now.getTime()) + requiredQuietWindowMs(dirty.priority);
    const maxWaitTarget = toTimestampMs(dirty.dirtySince, now.getTime()) + MAX_DEBOUNCE_WAIT_MS;
    const minIntervalTarget = lastBuildAt ? toTimestampMs(lastBuildAt, 0) + BUILD_MIN_INTERVAL_MS : 0;
    nextEligibleAt = new Date(Math.max(Math.min(quietTarget, maxWaitTarget), minIntervalTarget)).toISOString();
  }

  return {
    ok: true,
    policy: 'trailing-debounce-v2',
    now: now.toISOString(),
    bjDate,
    buildCountToday: daily.count,
    limits: {
      editDailyLimit: EDIT_DAILY_LIMIT,
      publishDailyLimit: PUBLISH_DAILY_LIMIT,
      publishDebounceMinutes: PUBLISH_DEBOUNCE_MS / 60_000,
      editDebounceMinutes: EDIT_DEBOUNCE_MS / 60_000,
      maxWaitMinutes: MAX_DEBOUNCE_WAIT_MS / 60_000,
    },
    paused: Boolean(pause),
    pause,
    dirty,
    nextEligibleAt,
    lastBuildAt,
    baseline: baseline
      ? {
          source: baseline.source,
          lastSeenEdited: baseline.lastSeenEdited,
          nextPublishAt: baseline.nextPublishAt ? new Date(baseline.nextPublishAt).toISOString() : null,
          publishedCount: baseline.publishedEntries?.length ?? null,
        }
      : null,
  };
}

// ---- 定时任务分发 ----

async function runGuarded(env, guardKey, guardValue, label, task) {
  if (env.BLOG_STATE) {
    const last = await env.BLOG_STATE.get(guardKey);
    if (last === guardValue) return { skipped: 'already-ran', label };
    await env.BLOG_STATE.put(guardKey, guardValue); // 先占位防并发重复，失败再释放补跑
  }
  try {
    const result = await task();
    console.log(`[scheduler] ${label} 完成`, JSON.stringify(result));
    return result;
  } catch (error) {
    if (env.BLOG_STATE) await env.BLOG_STATE.delete(guardKey).catch(() => {});
    throw error;
  }
}

export async function runScheduled(env, scheduledTime = Date.now()) {
  const now = new Date(scheduledTime);
  const results = {};
  const step = async (name, fn) => {
    try {
      results[name] = await fn();
    } catch (error) {
      console.error(`[scheduler] ${name} 失败`, error);
      results[name] = { error: error instanceof Error ? error.message : String(error) };
    }
  };

  await step('poll', () => pollBlogChanges(env, now));
  await step('build', () => dispatchBuildIfDirty(env, now));

  const utcHour = now.getUTCHours();
  if (utcHour >= 1 && utcHour < 4) {
    await step('analytics', async () => {
      if (!analyticsConfigured(env)) return { skipped: 'analytics 配置不全' };
      return runGuarded(env, 'analytics_last_run', now.toISOString().slice(0, 10), 'analytics', () => runAnalytics(env));
    });
  }

  if (now.getUTCDay() === 1 && utcHour < 4) {
    await step('newsletter', () =>
      runGuarded(env, 'newsletter_last_run', now.toISOString().slice(0, 10), 'newsletter', () => runNewsletter(env)),
    );
  }

  return results;
}
