/**
 * [INPUT]: 已核验的文章、订阅信息与邮件配置。
 * [OUTPUT]: 邮件正文、投递结果和发送记录。
 * [POS]: 订阅与周刊的邮件服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// 发信与邮件模板，平移自 src/lib/newsletter.tsx 与 src/lib/emails/*.tsx。
// 模板从 React Email 简化为等价手写 HTML，文案与链接结构保留；
// 差异：周刊模板去掉了 LXGW WenKai 网络字体 @import（邮件客户端支持差且拖慢加载）。

import { escapeHtml, signSubscriberToken } from './crypto-util.js';
import { ensureNamedDataSource, notionFetch, queryDataSource } from './notion.js';

const UNSUB_PLACEHOLDER = '{{UNSUB_URL}}';

export function siteOrigin(env) {
  return (env.SITE_URL || env.NEXT_PUBLIC_SITE_URL || 'https://lingyi.me').replace(/\/$/, '');
}

export function newsletterFrom(env) {
  return env.NEWSLETTER_FROM || 'LingYi <newsletter@lingyi.me>';
}

async function resendRequest(env, path, body) {
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY 未配置');
  const response = await fetch(`https://api.resend.com${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'User-Agent': 'lingyi-blog-newsletter/1.0',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Resend ${path} 失败 ${response.status}: ${text.slice(0, 200)}`);
  }
  return response.json();
}

export async function sendTransactionalEmail(env, to, subject, html, text) {
  await resendRequest(env, '/emails', { from: newsletterFrom(env), to, subject, html, text });
}

/** 一键退订链接：GET 出确认页，POST 直接退订（RFC 8058 One-Click） */
export async function unsubscribeUrl(env, email) {
  const token = await signSubscriberToken(env, email);
  return `${siteOrigin(env)}/api/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;
}

/**
 * 逐人发送周刊：现有 Resend key 仅 Sending access，无法管理 Audience/Broadcast，
 * 每人一封，退订链接与 List-Unsubscribe 头按收件人个性化（与原实现一致）。
 * 注意 Worker 免费版单次调用子请求上限 50 个：订阅者超过约 40 人时
 * 一次 scheduled 调用发不完，需要分批到多次 cron 或升级付费版（见 README）。
 */
export async function sendDigestToRecipients(env, recipients, subject, html, text) {
  for (const email of recipients) {
    const unsub = await unsubscribeUrl(env, email);
    await resendRequest(env, '/emails', {
      from: newsletterFrom(env),
      to: [email],
      subject,
      html: html.replaceAll(UNSUB_PLACEHOLDER, unsub),
      text: text.replaceAll(UNSUB_PLACEHOLDER, unsub),
      headers: {
        'List-Unsubscribe': `<${unsub}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
  }
  console.log('[newsletter] 周刊已逐人发送', recipients.length, '位订阅者');
}

// ---- 发送记录库（周刊去重 + 投递事件落库）----

function ensureSentLogDataSource(env) {
  return ensureNamedDataSource(env, {
    kvKey: 'sent_log_ds_id',
    configuredDatabaseId: env.NEWSLETTER_SENT_LOG_DATABASE_ID,
    title: '发送记录',
    initialProperties: {
      Slug: { title: {} },
      SentAt: { date: {} },
      Recipients: { number: {} },
    },
  });
}

export async function hasBeenSent(env, slug) {
  const dataSourceId = await ensureSentLogDataSource(env);
  const response = await queryDataSource(env, dataSourceId, {
    filter: { property: 'Slug', title: { equals: slug } },
    page_size: 1,
  });
  return (response.results || []).length > 0;
}

export async function recordSent(env, slug, recipients) {
  const dataSourceId = await ensureSentLogDataSource(env);
  await notionFetch(env, '/pages', {
    method: 'POST',
    body: {
      parent: { type: 'data_source_id', data_source_id: dataSourceId },
      properties: {
        Slug: { title: [{ text: { content: slug } }] },
        SentAt: { date: { start: new Date().toISOString() } },
        Recipients: { number: recipients },
      },
    },
  });
}

/** 退信 / 投诉等投递事件写入发送记录，同一条事件只记一次 */
export async function recordDeliveryEvent(env, type, email, messageId) {
  const slug = `${type}:${email}:${messageId}`;
  if (await hasBeenSent(env, slug)) return;
  await recordSent(env, slug, 1);
}

// ---- 邮件模板（等价 HTML，保留原样式与文案）----

const DARK_STYLE = `<style>
@media (prefers-color-scheme: dark) {
  .ny-body { background-color: #191919 !important; }
  .ny-card { background-color: #202020 !important; }
  .ny-text { color: #d4d4d4 !important; }
  .ny-muted { color: #9b9b9b !important; }
  .ny-divider { border-color: #333333 !important; }
  .ny-title a { color: #ededed !important; }
}
</style>`;

function emailShell(preview, innerHtml) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" />${DARK_STYLE}</head>
<body class="ny-body" style="margin:0;padding:24px 12px;background-color:#f7f7f5;font-family:-apple-system,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preview)}</div>
<div class="ny-card" style="max-width:560px;margin:0 auto;background-color:#ffffff;border-radius:8px;padding:32px 28px;">
${innerHtml}
</div>
</body></html>`;
}

const BRAND = `<p class="ny-text" style="margin:0;font-size:15px;font-weight:600;color:#37352f;">凌一 · LingYi</p>`;
const DIVIDER = `<hr class="ny-divider" style="border:none;border-top:1px solid #e9e9e7;margin:24px 0 12px;" />`;

export function renderConfirmEmail(confirmUrl) {
  const html = emailShell('确认订阅凌一的博客更新', `${BRAND}
<p class="ny-text" style="margin:20px 0 8px;font-size:15px;line-height:1.7;color:#37352f;">你好，有人用这个邮箱订阅了 lingyi.me 的文章更新。如果不是你本人操作，忽略这封邮件即可，不会添加任何订阅。</p>
<p class="ny-text" style="margin:0 0 20px;font-size:15px;color:#37352f;">点击下面的按钮确认订阅，之后每周一你会收到一封汇总上周更新的邮件。</p>
<a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background-color:#37352f;color:#ffffff;border-radius:6px;padding:10px 20px;font-size:14px;text-decoration:none;">确认订阅</a>
${DIVIDER}
<p class="ny-muted" style="margin:0;font-size:12px;line-height:1.7;color:#9b9b9b;">如果按钮无法点击，复制这个链接到浏览器打开：</p>
<p class="ny-muted" style="margin:4px 0 0;font-size:12px;word-break:break-all;color:#9b9b9b;"><a href="${escapeHtml(confirmUrl)}" style="color:#9b9b9b;">${escapeHtml(confirmUrl)}</a></p>`);
  const text = `凌一 · LingYi

你好，有人用这个邮箱订阅了 lingyi.me 的文章更新。如果不是你本人操作，忽略这封邮件即可，不会添加任何订阅。

点击下面的链接确认订阅，之后每周一你会收到一封汇总上周更新的邮件：
${confirmUrl}`;
  return { html, text };
}

export function renderWelcomeEmail(siteUrl, posts) {
  const postsHtml = posts.length
    ? `<div style="margin:16px 0;">
<p class="ny-muted" style="margin:0 0 8px;font-size:12px;color:#787774;">最近的文章</p>
${posts.map((post) => `<p class="ny-text" style="margin:0 0 8px;font-size:14px;line-height:1.6;">· <a href="${escapeHtml(post.url)}" style="color:#37352f;text-decoration:none;">${escapeHtml(post.title)}</a></p>`).join('\n')}
</div>`
    : '';
  const html = emailShell('订阅成功，欢迎加入', `${BRAND}
<p class="ny-text" style="margin:20px 0 8px;font-size:15px;line-height:1.7;color:#37352f;">订阅成功。之后每周一早上你会收到一封邮件，汇总 lingyi.me 一周的新文章；不想等周报的话，也可以随时通过 <a href="${escapeHtml(siteUrl)}/rss" style="color:#37352f;">RSS</a> 实时阅读。</p>
${postsHtml}
<hr class="ny-divider" style="border:none;border-top:1px solid #e9e9e7;margin:20px 0 12px;" />
<p class="ny-muted" style="margin:0;font-size:12px;color:#9b9b9b;">这封是订阅确认后的欢迎邮件，日常更新不会单独打扰你。周刊邮件里随时可以一键退订。</p>`);
  const postsText = posts.length
    ? `\n最近的文章：\n${posts.map((post) => `· ${post.title} ${post.url}`).join('\n')}\n`
    : '';
  const text = `凌一 · LingYi

订阅成功。之后每周一早上你会收到一封邮件，汇总 lingyi.me 一周的新文章；不想等周报的话，也可以随时通过 RSS 实时阅读：${siteUrl}/rss
${postsText}
这封是订阅确认后的欢迎邮件，日常更新不会单独打扰你。周刊邮件里随时可以一键退订。`;
  return { html, text };
}

export function renderDigestEmail(posts, issueLabel, siteUrl) {
  const preview = `本期 ${posts.length} 篇更新：${posts.slice(0, 3).map((post) => post.title).join('、')}`;
  const postsHtml = posts.map((post, index) => `<div style="padding:16px 0;">
${post.coverUrl ? `<img src="${escapeHtml(post.coverUrl)}" alt="${escapeHtml(post.title)}" style="width:100%;max-width:504px;border-radius:6px;margin-bottom:12px;display:block;" />` : ''}
<p class="ny-title" style="margin:0 0 6px;font-size:17px;font-weight:600;line-height:1.4;"><a href="${escapeHtml(post.url)}" style="color:#37352f;text-decoration:none;">${escapeHtml(post.title)}</a></p>
<p class="ny-muted" style="margin:0;font-size:14px;line-height:1.7;color:#787774;">${escapeHtml(post.excerpt)}</p>
<p style="margin:10px 0 0;font-size:14px;"><a href="${escapeHtml(post.url)}" style="color:#37352f;text-decoration:underline;">阅读全文 →</a></p>
${index < posts.length - 1 ? '<hr class="ny-divider" style="border:none;border-top:1px solid #efefee;margin:24px 0 0;" />' : ''}
</div>`).join('\n');
  const html = emailShell(preview, `${BRAND}
<p class="ny-muted" style="margin:4px 0 0;font-size:12px;color:#787774;">${escapeHtml(issueLabel)}</p>
<hr class="ny-divider" style="border:none;border-top:1px solid #e9e9e7;margin:20px 0 8px;" />
<p class="ny-text" style="margin:8px 0 0;font-size:15px;line-height:1.8;color:#37352f;">Hi，我是凌一。</p>
<p class="ny-text" style="margin:8px 0 0;font-size:15px;line-height:1.8;color:#37352f;">这期收录了 ${posts.length} 篇，都是我自己试过、觉得值得说的东西，没有水文。挑感兴趣的点进去看就行，读完有任何想法，直接回这封邮件就好。</p>
${postsHtml}
<p class="ny-text" style="margin:16px 0 0;font-size:15px;line-height:1.8;color:#37352f;">这期就到这里，我们下周见。</p>
<hr class="ny-divider" style="border:none;border-top:1px solid #e9e9e7;margin:8px 0 16px;" />
<p class="ny-muted" style="margin:0;font-size:12px;line-height:1.7;color:#9b9b9b;">每周一封，汇总近期更新。你可以在 <a href="${escapeHtml(siteUrl)}" style="color:#787774;">lingyi.me</a> 随时阅读，或通过 <a href="${escapeHtml(siteUrl)}/rss" style="color:#787774;">RSS</a> 订阅。</p>
<p class="ny-muted" style="margin:8px 0 0;font-size:12px;color:#9b9b9b;"><a href="${UNSUB_PLACEHOLDER}" style="color:#9b9b9b;text-decoration:underline;">退订</a></p>`);
  const text = `凌一 · LingYi
${issueLabel}

Hi，我是凌一。

这期收录了 ${posts.length} 篇，都是我自己试过、觉得值得说的东西，没有水文。挑感兴趣的点进去看就行，读完有任何想法，直接回这封邮件就好。

${posts.map((post) => `${post.title}\n${post.excerpt}\n阅读全文：${post.url}`).join('\n\n')}

这期就到这里，我们下周见。

每周一封，汇总近期更新。你可以在 lingyi.me（${siteUrl}）随时阅读，或通过 RSS 订阅：${siteUrl}/rss
退订：${UNSUB_PLACEHOLDER}`;
  return { html, text };
}
