/**
 * [INPUT]: HTTP 请求、定时事件与 Worker 绑定。
 * [OUTPUT]: 接口响应、欢迎邮件和定时任务。
 * [POS]: Worker 路由与调度入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// simple-blog-api：lingyi.me 接口 Worker（Cloudflare 免费版迁移）
// 路由与原 Next.js 接口保持一致，另加 /api/notion-webhook 与 /api/health。
// 原 /api/cron/* 保留为带 CRON_SECRET 的手动触发入口，正式调度走 scheduled。

import { analyticsConfigured, runAnalytics } from './analytics.js';
import { listPublishedPosts, readablePosts } from './blog.js';
import {
  base64ToBytes,
  bytesToBase64,
  escapeHtml,
  hmacHex,
  hmacSha256,
  signSubscriberToken,
  timingSafeEqualString,
  verifySubscriberToken,
} from './crypto-util.js';
import { renderConfirmEmail, renderWelcomeEmail, sendTransactionalEmail, siteOrigin, recordDeliveryEvent } from './newsletter.js';
import { runNewsletter } from './newsletter-job.js';
import { notionFetch, notionToken } from './notion.js';
import { handlePreviewRequest } from './preview.js';
import { handlePreviewPage, isPreviewPagePath } from './preview-pages.js';
import {
  flushBuildNow,
  getBuildStatus,
  isFutureScheduledPage,
  isPagePublished,
  lookupPublishedBaseline,
  markDirty,
  pageEntrySignature,
  pauseAutoBuild,
  runScheduled,
} from './scheduler.js';
import { confirmSubscriber, markUnsubscribed, subscribeEmail } from './subscribe.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// 跨域放行：预览阶段 Pages 临时域名与 workers.dev 不同源，views/subscribe 需要 CORS。
// 正式绑同域路由后可收紧为 https://lingyi.me。
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...extraHeaders },
  });
}

function htmlPage(title, body, { ok = true, extra = '' } = {}) {
  const color = ok ? '#37352f' : '#c0392b';
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#f7f7f5;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">
  <main style="max-width:560px;margin:64px auto;padding:32px 28px;background:#fff;border-radius:8px;">
    <h1 style="margin:0 0 12px;font-size:20px;color:${color};">${escapeHtml(title)}</h1>
    <p style="margin:0;font-size:15px;line-height:1.7;color:#787774;">${body}</p>
    ${extra}
  </main>
</body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' },
  });
}

// ---- 阅读计数：Upstash REST，键名 post:views:<slug> 不变，保历史计数 ----

async function upstash(env, command, key) {
  if (!env.KV_REST_API_URL || !env.KV_REST_API_TOKEN) return null;
  const response = await fetch(`${env.KV_REST_API_URL.replace(/\/$/, '')}/${command}/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${env.KV_REST_API_TOKEN}` },
  });
  if (!response.ok) throw new Error(`Upstash ${command} 失败 ${response.status}`);
  const data = await response.json();
  return data.result;
}

async function handleViews(env, slug, method) {
  const noStore = { 'Cache-Control': 'no-cache, no-store, must-revalidate' };
  try {
    // 未配置 Upstash 时降级返回 0 不报错（与原 kv.ts 一致）
    const result = method === 'POST' ? await upstash(env, 'incr', `post:views:${slug}`) : await upstash(env, 'get', `post:views:${slug}`);
    return json({ views: Number(result) || 0 }, 200, noStore);
  } catch (error) {
    console.error('[views] 计数失败，降级返回 0', error);
    return json({ views: 0 }, 200, noStore);
  }
}

// ---- 订阅 ----

// isolate 内简易限流：同一 IP 每分钟最多 5 次（原实现为进程内 Map，语义相同；
// Worker 多 isolate 时各算各的，严格限流需 Cloudflare Rate Limiting 规则，见 README）
const attempts = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const record = attempts.get(ip);
  if (!record || record.resetAt < now) {
    attempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  record.count += 1;
  return record.count > 5;
}

async function handleSubscribe(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (isRateLimited(ip)) return json({ error: '请求太频繁，请稍后再试。' }, 429);

  let email = '';
  try {
    const body = await request.json();
    email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  } catch {
    return json({ error: '请求格式错误。' }, 400);
  }
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    return json({ error: '请输入有效的邮箱地址。' }, 400);
  }

  try {
    const result = await subscribeEmail(env, email);
    if (result.duplicate && result.status === '已订阅') {
      return json({ ok: true, duplicate: true });
    }
    // 新订阅 / 待确认 / 已退订后重新订阅：都发确认邮件完成双重确认
    const token = await signSubscriberToken(env, email);
    const confirmUrl = `${siteOrigin(env)}/api/subscribe/confirm?email=${encodeURIComponent(email)}&token=${token}`;
    const { html, text } = renderConfirmEmail(confirmUrl);
    await sendTransactionalEmail(env, email, '确认订阅凌一的博客', html, text);
    return json({ ok: true, needsConfirmation: true });
  } catch (error) {
    console.error('[subscribe] 订阅处理失败', error);
    return json({ error: '订阅失败，请稍后重试。' }, 500);
  }
}

async function handleSubscribeConfirm(url, env) {
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  const token = url.searchParams.get('token') || '';
  if (!email || !token) {
    return htmlPage('链接无效', '确认链接缺少参数，请回到订阅页重新提交邮箱。', { ok: false });
  }
  try {
    if (!(await verifySubscriberToken(env, email, token))) {
      return htmlPage('链接无效', '确认链接校验失败或已过期，请回到订阅页重新提交邮箱。', { ok: false });
    }
    const changed = await confirmSubscriber(env, email);
    if (!changed) {
      return htmlPage('订阅已确认', '这个邮箱已在订阅名单中，无需重复确认。');
    }
    // 欢迎邮件失败不推翻已确认状态（原实现会报错页，这里降级为只打日志）
    try {
      const siteUrl = siteOrigin(env);
      const posts = await listPublishedPosts(env, siteUrl);
      const latest = await readablePosts(posts.filter((post) => post.type === 'post').slice(0, 3), siteUrl);
      const { html, text } = renderWelcomeEmail(siteUrl, latest);
      await sendTransactionalEmail(env, email, '欢迎订阅凌一的博客', html, text);
    } catch (error) {
      console.error('[subscribe] 欢迎邮件发送失败（订阅已确认）', error);
    }
    return htmlPage('订阅已确认', '欢迎加入！之后每周一早上会收到一封汇总上周更新的邮件，欢迎邮件正在路上。');
  } catch (error) {
    console.error('[subscribe] 确认订阅失败', error);
    return htmlPage('确认失败', '处理确认请求时出现问题，请稍后重试或回到订阅页重新提交邮箱。', { ok: false });
  }
}

async function handleUnsubscribe(request, url, env) {
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  const token = url.searchParams.get('token') || '';
  if (!email || !(await verifySubscriberToken(env, email, token))) {
    return htmlPage('链接无效', '退订链接校验失败，请直接回复邮件联系我们处理。');
  }
  if (request.method === 'GET') {
    const extra = `<form method="post" action="/api/unsubscribe?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}" style="margin-top:20px;">
    <button type="submit" style="background:#37352f;color:#fff;border:none;border-radius:6px;padding:10px 20px;font-size:14px;cursor:pointer;">确认退订</button>
  </form>`;
    return htmlPage('确认退订', `即将为 ${escapeHtml(email)} 退订 lingyi.me 的周刊邮件，确认后立即生效。`, { extra });
  }
  try {
    await markUnsubscribed(env, email);
    // One-Click POST（邮件客户端发起）要求 200/202 返回；浏览器表单也复用这个结果页
    return htmlPage('已退订', `${escapeHtml(email)} 已退订周刊邮件，不会再收到更新通知。RSS 订阅不受影响。`);
  } catch (error) {
    console.error('[unsubscribe] 退订处理失败', error);
    return htmlPage('退订失败', '处理退订请求时出现问题，请稍后重试或直接回复邮件联系我们。');
  }
}

// ---- Notion 图片代理（平移白名单与换签名逻辑）----

const ALLOWED_HOST_SUFFIXES = ['.amazonaws.com', '.notion.so'];
const IMAGE_FETCH_TIMEOUT_MS = 15_000;

function isAllowedImageUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    return ALLOWED_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

async function resolveFreshImageUrl(env, blockId, pageId) {
  if (!notionToken(env)) return null;
  try {
    if (blockId) {
      const block = await notionFetch(env, `/blocks/${blockId}`);
      const content = block?.[block.type];
      const fresh = content?.file?.url || content?.external?.url;
      if (fresh && isAllowedImageUrl(fresh)) return fresh;
    }
    if (pageId) {
      const page = await notionFetch(env, `/pages/${pageId}`);
      const fresh = page?.cover?.file?.url || page?.cover?.external?.url;
      if (fresh && isAllowedImageUrl(fresh)) return fresh;
    }
  } catch (error) {
    console.warn('[notion-image] 刷新签名失败', error);
  }
  return null;
}

async function fetchUpstreamImage(url) {
  try {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
    // 防御重定向跳出白名单域名
    if (response.url && !isAllowedImageUrl(response.url)) return null;
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) return null;
    if (!/^(image|video|audio)\//.test(contentType) && contentType !== 'application/pdf') return null;
    if (!response.body) return null;
    return { body: response.body, contentType };
  } catch {
    return null;
  }
}

async function handleNotionImage(url, env) {
  const u = url.searchParams.get('u');
  const blockId = url.searchParams.get('b');
  const pageId = url.searchParams.get('p');
  if (!u && !blockId && !pageId) {
    return new Response('Bad request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  let result = u && isAllowedImageUrl(u) ? await fetchUpstreamImage(u) : null;
  if (!result) {
    const fresh = await resolveFreshImageUrl(env, blockId, pageId);
    if (fresh) result = await fetchUpstreamImage(fresh);
  }
  if (!result) {
    return new Response('Image unavailable', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return new Response(result.body, {
    status: 200,
    headers: {
      'Content-Type': result.contentType || 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable',
    },
  });
}

// ---- Resend webhook（Svix 验签，平移原逻辑）----

async function verifySvixSignature(request, env, rawBody) {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) return false;
  const id = request.headers.get('svix-id');
  const timestamp = request.headers.get('svix-timestamp');
  const signatures = (request.headers.get('svix-signature') || '').split(' ').filter(Boolean);
  if (!id || !timestamp || signatures.length === 0) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;

  let keyBytes;
  try {
    keyBytes = base64ToBytes(secret.replace(/^whsec_/, ''));
  } catch {
    return false;
  }
  const expected = bytesToBase64(await hmacSha256(keyBytes, `${id}.${timestamp}.${rawBody}`));
  return signatures.some((signature) => timingSafeEqualString(signature, `v1,${expected}`));
}

async function handleResendWebhook(request, env) {
  const rawBody = await request.text();
  if (!(await verifySvixSignature(request, env, rawBody))) {
    return json({ ok: false, error: 'Invalid signature' }, 401);
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: 'Invalid payload' }, 400);
  }

  try {
    if (event.type === 'contact.updated' && event.data?.unsubscribed && event.data?.email) {
      await markUnsubscribed(env, event.data.email.toLowerCase());
      console.log('[webhook] 已同步退订', event.data.email);
      return json({ ok: true });
    }
    if (event.type === 'email.bounced' || event.type === 'email.complained') {
      // bounced/complained 的 payload 没有 data.email，收件人只在 data.to 数组里
      const email = (event.data?.email || event.data?.to?.[0] || '').toLowerCase();
      if (!email) return json({ ok: true, ignored: event.type });
      const messageId = event.data?.email_id || event.data?.message_id || 'unknown';
      await recordDeliveryEvent(env, event.type, email, messageId);
      console.log('[webhook] 已记录投递事件', event.type, email);
      return json({ ok: true });
    }
    // delivered / opened / clicked 等事件暂不落库
    return json({ ok: true, ignored: event.type });
  } catch (error) {
    console.error('[webhook] 处理 Resend 事件失败', error);
    return json({ ok: false }, 500);
  }
}

// ---- Notion webhook：只写脏标记，不立即构建 ----
//
// 建订阅时 Notion 先 POST { verification_token }，需把该 token 填回 Notion 后台完成验证，
// 之后每个事件带 X-Notion-Signature: sha256=<HMAC hex>，密钥就是 verification_token。
// token 来源优先级：secret NOTION_WEBHOOK_SECRET → BLOG_STATE KV 里首次验证时存下的值。
// 首次验证只存第一个 token，后续不同的 verification_token 一律拒绝（防冒充重置）。
// 防先占：Worker 先于订阅部署时，任何人都能 POST 一个假 verification_token 占位。
// 因此未配 NOTION_WEBHOOK_SECRET 且 KV 无已存 token 时，只有显式打开
// NOTION_WEBHOOK_ACCEPT_VERIFICATION=1（建订阅的短窗口内临时打开，验证完关掉）
// 才接受并保存新 token；其余情况一律拒绝保存。

async function notionWebhookSecret(env) {
  if (env.NOTION_WEBHOOK_SECRET) return env.NOTION_WEBHOOK_SECRET;
  if (env.BLOG_STATE) return env.BLOG_STATE.get('notion_webhook_secret').catch(() => null);
  return null;
}

function normalizeId(id) {
  return String(id || '').replaceAll('-', '').toLowerCase();
}

/**
 * 只关心博客库的页面事件：订阅名单/发送记录库、缺 parent、非 page 事件一律忽略。
 * NOTION_WEBHOOK_ACCEPT_ALL=1 仅作应急总开关。
 */
function isBlogEvent(env, event) {
  if (env.NOTION_WEBHOOK_ACCEPT_ALL === '1') return true;
  const eventType = String(event?.type || '');
  if (eventType && !eventType.startsWith('page.')) return false;

  const blogIds = [env.NOTION_DATABASE_ID, env.NOTION_DATA_SOURCE_ID].filter(Boolean).map(normalizeId);
  if (blogIds.length === 0) return true;
  const parent = event.data?.parent;
  if (!parent) return false;
  const candidates = [parent.id, parent.data_source_id, parent.database_id].filter(Boolean).map(normalizeId);
  if (candidates.length === 0) return false;
  return candidates.some((candidate) => blogIds.includes(candidate));
}

/**
 * 过滤纯草稿与未来定时文章事件，并区分新文发布/下线/改 Slug（publish）与已发布老文编辑（edit）。
 */
async function classifyWebhookPageEvent(env, payload) {
  const entityId = payload.entity?.id || null;
  const entityType = payload.entity?.type || null;
  if (!entityId || (entityType && entityType !== 'page') || !notionToken(env)) {
    return { action: 'dirty', priority: 'edit', reason: 'notion-webhook' };
  }

  const baselineHit = await lookupPublishedBaseline(env, entityId);
  const wasPublished = baselineHit ? baselineHit.found : null;
  if (payload.type === 'page.deleted') {
    if (wasPublished === false) return { action: 'ignore', ignoreReason: 'draft-deleted' };
    return { action: 'dirty', priority: 'publish', reason: 'notion-webhook:unpublish' };
  }

  try {
    const page = await notionFetch(env, `/pages/${entityId}`);
    const publishedNow = isPagePublished(page);
    if (!publishedNow) {
      if (wasPublished === true) {
        return { action: 'dirty', priority: 'publish', reason: 'notion-webhook:unpublish' };
      }
      return { action: 'ignore', ignoreReason: 'draft-page' };
    }
    // 未来定时发布文章尚未对外可见，编辑正文不提前触发构建（由轮询记下 nextPublishAt 到点触发）
    if (isFutureScheduledPage(page)) {
      if (wasPublished === true) {
        return { action: 'dirty', priority: 'publish', reason: 'notion-webhook:unpublish' };
      }
      return { action: 'ignore', ignoreReason: 'future-scheduled-post' };
    }
    if (wasPublished === false) {
      return { action: 'dirty', priority: 'publish', reason: 'notion-webhook:new-post' };
    }
    if (wasPublished === true && baselineHit.entry !== pageEntrySignature(page)) {
      return {
        action: 'dirty',
        priority: 'publish',
        reason: 'notion-webhook:slug-changed',
        eventAt: page.last_edited_time || payload.timestamp || undefined,
      };
    }
    return {
      action: 'dirty',
      priority: 'edit',
      reason: 'notion-webhook:edit',
      eventAt: page.last_edited_time || payload.timestamp || undefined,
    };
  } catch (error) {
    if (error?.status === 404) {
      if (wasPublished === false) return { action: 'ignore', ignoreReason: 'draft-not-found' };
      return { action: 'dirty', priority: 'publish', reason: 'notion-webhook:unpublish' };
    }
    console.warn('[notion-webhook] 查询页面发布状态失败，降级为 edit 脏标记', error);
    return { action: 'dirty', priority: 'edit', reason: 'notion-webhook:fallback' };
  }
}

async function handleNotionWebhook(request, env) {
  const rawBody = await request.text();
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: 'Invalid payload' }, 400);
  }

  if (typeof payload.verification_token === 'string' && payload.verification_token) {
    const existing = await notionWebhookSecret(env);
    if (existing && !timingSafeEqualString(existing, payload.verification_token)) {
      console.warn('[notion-webhook] 收到与已存 token 不同的 verification_token，已拒绝');
      return json({ ok: false, error: 'Verification token mismatch' }, 401);
    }
    if (!existing) {
      if (env.NOTION_WEBHOOK_ACCEPT_VERIFICATION !== '1') {
        console.warn('[notion-webhook] 验证窗口未打开，拒绝保存 verification_token');
        return json({ ok: false, error: 'Verification window closed' }, 403);
      }
      if (!env.BLOG_STATE) {
        console.error('[notion-webhook] BLOG_STATE 未绑定，verification_token 无处保存');
        return json({ ok: false, error: 'BLOG_STATE not bound' }, 500);
      }
      await env.BLOG_STATE.put('notion_webhook_secret', payload.verification_token);
      console.log('[notion-webhook] 已保存 verification_token，请从 KV 读取后填回 Notion 后台完成验证');
    }
    // 不在响应里回显 token
    return json({ ok: true, verification: true });
  }

  const secret = await notionWebhookSecret(env);
  if (!secret) {
    console.warn('[notion-webhook] 尚未完成验证（无 token），拒绝事件');
    return json({ ok: false, error: 'Webhook not verified' }, 401);
  }
  const signature = request.headers.get('x-notion-signature') || '';
  const expected = `sha256=${await hmacHex(secret, rawBody)}`;
  if (!timingSafeEqualString(signature, expected)) {
    return json({ ok: false, error: 'Invalid signature' }, 401);
  }

  if (!isBlogEvent(env, payload)) {
    return json({ ok: true, ignored: payload.type || 'unknown', reason: 'not-blog-page-event' });
  }

  const decision = await classifyWebhookPageEvent(env, payload);
  if (decision.action === 'ignore') {
    return json({ ok: true, ignored: payload.type || 'unknown', reason: decision.ignoreReason });
  }

  await markDirty(
    env,
    decision.reason,
    {
      type: payload.type || null,
      entityId: payload.entity?.id || null,
      entityType: payload.entity?.type || null,
      timestamp: payload.timestamp || null,
      receivedAt: new Date().toISOString(),
    },
    {
      priority: decision.priority,
      eventAt: decision.eventAt || payload.timestamp || undefined,
    },
  );
  return json({ ok: true, priority: decision.priority, reason: decision.reason });
}

// ---- 手动 cron 入口（原路径保留，CRON_SECRET 鉴权）----

function cronAuthorized(request, env) {
  if (!env.CRON_SECRET) return false;
  return timingSafeEqualString(request.headers.get('authorization') || '', `Bearer ${env.CRON_SECRET}`);
}

async function handleCronManual(kind, url, env) {
  try {
    if (kind === 'analytics') {
      if (!analyticsConfigured(env)) return json({ ok: true, skipped: 'analytics 配置不全' }, 200, { 'Cache-Control': 'private, no-store' });
      const result = await runAnalytics(env, { date: url.searchParams.get('date') || undefined });
      return json(result, 200, { 'Cache-Control': 'private, no-store' });
    }
    const result = await runNewsletter(env);
    return json(result, 200, { 'Cache-Control': 'private, no-store' });
  } catch (error) {
    console.error(`[cron] ${kind} 手动触发失败`, error);
    return json({ ok: false, error: error instanceof Error ? error.message : 'Unknown error' }, 500, { 'Cache-Control': 'private, no-store' });
  }
}

async function readOptionalJsonBody(request) {
  try {
    const text = await request.text();
    if (!text.trim()) return {};
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function handleBuildControl(pathname, request, env) {
  const noStore = { 'Cache-Control': 'private, no-store' };
  try {
    if (pathname === '/api/cron/build-status') {
      const status = await getBuildStatus(env);
      return json(status, 200, noStore);
    }
    const body = await readOptionalJsonBody(request);
    if (body === null) {
      return json({ ok: false, error: 'Invalid JSON body' }, 400, noStore);
    }
    if (pathname === '/api/cron/build-pause') {
      const result = await pauseAutoBuild(env, {
        minutes: body.minutes,
        reason: body.reason,
        resume: Boolean(body.resume),
      });
      return json(result, 200, noStore);
    }
    if (pathname === '/api/cron/build-flush') {
      const result = await flushBuildNow(env, {
        force: body.force !== false,
        reason: body.reason || 'manual-flush',
        bypassLimit: Boolean(body.bypassLimit),
      });
      const status = result.ok || result.skipped === 'not-dirty' ? 200 : result.skipped === 'daily-limit' ? 429 : 502;
      return json(result, status, noStore);
    }
    return json({ ok: false, error: 'Not found' }, 404, noStore);
  } catch (error) {
    console.error(`[build-control] ${pathname} 执行失败`, error);
    return json({ ok: false, error: error instanceof Error ? error.message : 'Unknown error' }, 500, noStore);
  }
}

// ---- 路由 ----

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (pathname === '/api/preview' || pathname.startsWith('/api/preview/')) {
      return handlePreviewRequest(request, env, url);
    }

    // 预览页面半：壳页无草稿数据，数据经上面已门禁的接口取。
    if (method === 'GET' && isPreviewPagePath(pathname)) {
      return handlePreviewPage(request, env, url);
    }

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

    if (pathname === '/api/health' && method === 'GET') {
      return json({
        ok: true,
        service: 'simple-blog-api',
        schedulerPolicy: 'trailing-debounce-v2',
        time: new Date().toISOString(),
        configured: {
          blogState: Boolean(env.BLOG_STATE),
          upstashViews: Boolean(env.KV_REST_API_URL && env.KV_REST_API_TOKEN),
          notion: Boolean(notionToken(env)),
          blogDatabase: Boolean(env.NOTION_DATABASE_ID || env.NOTION_DATA_SOURCE_ID),
          subscribers: Boolean(env.NOTION_SUBSCRIBERS_DATABASE_ID || env.NOTION_SUBSCRIBERS_PARENT_PAGE_ID),
          resend: Boolean(env.RESEND_API_KEY),
          resendWebhook: Boolean(env.RESEND_WEBHOOK_SECRET),
          notionWebhook: Boolean(env.NOTION_WEBHOOK_SECRET),
          subscriberToken: Boolean(env.NEWSLETTER_TOKEN_SECRET || env.CRON_SECRET),
          deployHook: Boolean(env.PAGES_DEPLOY_HOOK_URL),
          analytics: analyticsConfigured(env),
          preview: Boolean(env.PREVIEW_SECRET),
        },
      });
    }

    const viewsMatch = pathname.match(/^\/api\/views\/(.+)$/);
    if (viewsMatch && (method === 'GET' || method === 'POST')) {
      return handleViews(env, decodeURIComponent(viewsMatch[1]), method);
    }

    if (pathname === '/api/subscribe' && method === 'POST') return handleSubscribe(request, env);
    if (pathname === '/api/subscribe/confirm' && method === 'GET') return handleSubscribeConfirm(url, env);
    if (pathname === '/api/unsubscribe' && (method === 'GET' || method === 'POST')) return handleUnsubscribe(request, url, env);
    if (pathname === '/api/notion-image' && method === 'GET') return handleNotionImage(url, env);
    if (pathname === '/api/webhooks/resend' && method === 'POST') return handleResendWebhook(request, env);
    if (pathname === '/api/notion-webhook' && method === 'POST') return handleNotionWebhook(request, env);

    if ((pathname === '/api/cron/analytics' || pathname === '/api/cron/newsletter') && method === 'GET') {
      if (!cronAuthorized(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
      return handleCronManual(pathname.endsWith('analytics') ? 'analytics' : 'newsletter', url, env);
    }

    if (pathname === '/api/cron/build-status' && method === 'GET') {
      if (!cronAuthorized(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
      return handleBuildControl(pathname, request, env);
    }

    if ((pathname === '/api/cron/build-pause' || pathname === '/api/cron/build-flush') && method === 'POST') {
      if (!cronAuthorized(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
      return handleBuildControl(pathname, request, env);
    }

    return json({ ok: false, error: 'Not found' }, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env, event.scheduledTime));
  },
};
