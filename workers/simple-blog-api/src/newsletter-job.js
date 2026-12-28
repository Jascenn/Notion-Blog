/**
 * [INPUT]: 调度时间、文章、发送记录和订阅名单。
 * [OUTPUT]: 上一完整周期内可阅读的周刊及发送结果。
 * [POS]: 周一自动任务和手动任务共用的周刊入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { listPublishedPosts, readablePosts } from './blog.js';
import { hasBeenSent, recordSent, renderDigestEmail, sendDigestToRecipients, siteOrigin } from './newsletter.js';
import { listActiveSubscribers } from './subscribe.js';

/** 北京时间的本周一（YYYY-MM-DD），用作周刊期号去重 */
export function currentWeekMonday(now = new Date()) {
  const shanghai = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const day = shanghai.getUTCDay();
  const monday = new Date(shanghai.getTime() - ((day + 6) % 7) * 24 * 60 * 60 * 1000);
  return monday.toISOString().slice(0, 10);
}

const DAY = 86_400_000;

// 用本周一作为发信期号，统计区间左闭右开。补跑不改变边界。
export function digestWindow(now, configuredDays) {
  const monday = currentWeekMonday(now);
  const days = Number(configuredDays || 7);
  const end = Date.parse(`${monday}T00:00:00+08:00`);
  const start = end - (Number.isSafeInteger(days) && days > 0 ? days : 7) * DAY;
  const label = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 10).replace('-', '.');
  return { issue: `digest-${monday}`, start, end, range: `${label(start)} - ${label(end - 1)}` };
}

export async function runNewsletter(env, now = new Date()) {
  if (!env.RESEND_API_KEY) {
    return { ok: true, skipped: 'RESEND_API_KEY 未配置，跳过发送' };
  }

  const siteUrl = siteOrigin(env);
  const { issue, start, end, range } = digestWindow(now, env.NEWSLETTER_DIGEST_DAYS);
  const posts = await listPublishedPosts(env, siteUrl, { now: now.getTime() });
  const recent = posts.filter(({ type, releaseAt }) => type === 'post' && releaseAt >= start && releaseAt < end);
  if (!recent.length) return { ok: true, checked: 0, skipped: 'no-posts' };
  if (await hasBeenSent(env, issue)) return { ok: true, skipped: 'already-sent', issue };

  const subscribers = await listActiveSubscribers(env);
  if (!subscribers.length) return { ok: true, skipped: 'no-subscribers' };

  const verified = await readablePosts(recent, siteUrl);
  const excluded = recent.length - verified.length;
  if (excluded) console.warn('[newsletter] 未通过文章链接检查', { issue, excluded });
  // 尚未发信，全部失败时让调度器释放占位，留给本次周一窗口补跑。
  if (!verified.length) throw new Error('文章链接均未通过检查，暂停本期发送');

  const summary = `${end - start === 7 * DAY ? '上周' : '本期'} ${verified.length} 篇更新`;
  const subject = `凌一 newsletter｜${summary}（${range}）`;
  const { html, text } = renderDigestEmail(verified, `${summary} · ${range}`, siteUrl);
  await sendDigestToRecipients(env, subscribers, subject, html, text);
  await recordSent(env, issue, subscribers.length);
  return { ok: true, issue, posts: verified.length, excluded, recipients: subscribers.length };
}
