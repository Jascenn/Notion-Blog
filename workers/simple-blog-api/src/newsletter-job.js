// 周刊任务，平移自 src/app/api/cron/newsletter/route.ts（周一 00:00 UTC）。
// 差异：文章列表只取元数据（不拉正文），摘要只用 Summary 字段；Sentry 上报去掉。

import { listPublishedPosts } from './blog.js';
import { hasBeenSent, recordSent, renderDigestEmail, sendDigestToRecipients, siteOrigin } from './newsletter.js';
import { listActiveSubscribers } from './subscribe.js';

/** 北京时间的本周一（YYYY-MM-DD），用作周刊期号去重 */
export function currentWeekMonday(now = new Date()) {
  const shanghai = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const day = shanghai.getUTCDay();
  const monday = new Date(shanghai.getTime() - ((day + 6) % 7) * 24 * 60 * 60 * 1000);
  return monday.toISOString().slice(0, 10);
}

function formatShanghaiDate(iso) {
  const date = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${month}.${day}`;
}

export async function runNewsletter(env) {
  if (!env.RESEND_API_KEY) {
    return { ok: true, skipped: 'RESEND_API_KEY 未配置，跳过发送' };
  }

  const siteUrl = siteOrigin(env);
  const posts = await listPublishedPosts(env, siteUrl);
  const windowDays = Number(env.NEWSLETTER_DIGEST_DAYS || 7);
  const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const recent = posts.filter(
    (post) => post.type !== 'announcement' && new Date(post.publishedAt).getTime() >= cutoff,
  );
  if (recent.length === 0) return { ok: true, checked: 0, skipped: 'no-posts' };

  const monday = currentWeekMonday();
  const issueSlug = `digest-${monday}`;
  if (await hasBeenSent(env, issueSlug)) {
    return { ok: true, skipped: 'already-sent', issue: issueSlug };
  }

  const subscribers = await listActiveSubscribers(env);
  if (subscribers.length === 0) return { ok: true, skipped: 'no-subscribers' };

  const sunday = new Date(new Date(`${monday}T00:00:00Z`).getTime() + 6 * 24 * 60 * 60 * 1000);
  const issueLabel = `本周 ${recent.length} 篇更新 · ${monday.slice(5).replace('-', '.')} - ${sunday.toISOString().slice(5, 10).replace('-', '.')}`;
  const digestPosts = recent
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .map((post) => ({
      title: post.title,
      excerpt: post.excerpt || '',
      url: `${siteUrl}/${post.slug}`,
      coverUrl: post.coverUrl,
      dateLabel: formatShanghaiDate(post.publishedAt),
    }));

  const subject = `凌一 newsletter｜本周 ${recent.length} 篇更新（${monday.slice(5).replace('-', '.')} - ${sunday.toISOString().slice(5, 10).replace('-', '.')}）`;
  const { html, text } = renderDigestEmail(digestPosts, issueLabel, siteUrl);
  await sendDigestToRecipients(env, subscribers, subject, html, text);
  await recordSent(env, issueSlug, subscribers.length);

  return { ok: true, issue: issueSlug, posts: recent.length, recipients: subscribers.length };
}
