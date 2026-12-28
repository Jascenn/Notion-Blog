/**
 * [INPUT]: 读取发布记录、界面语言与展示模式。
 * [OUTPUT]: 提供中英文版本更新列表。
 * [POS]: 关于页复用此组件展示读者可见的更新。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
'use client';

import { useState } from 'react';
import previewStyles from '@/app/preview/optimized/optimized.module.css';
import type { OptimizedLocale } from '@/lib/optimized-i18n';

const changelogData = [
  {
    version: 'v2.6.1', date: '2026-12-28', title: '周刊按上周汇总，发信前检查链接',
    changes: [
      { type: '修复', color: 'text-red-500', text: '定时文章到发布后才会出现在周刊和欢迎邮件里。发信前会检查文章能否打开。' },
      { type: '优化', color: 'text-blue-500', text: '周一收到的周刊汇总上周一到周日的文章，标题里的日期和篇数与正文一致。' },
    ],
  },
  {
    version: 'v2.6.0', date: '2026-12-24', title: '导航接入每日未知，博客迁 Cloudflare',
    changes: [
      { type: '新增', color: 'text-green-500', text: '顶部导航新增「每日未知」，每天一篇你可能不知道的事，事实给出处、推测单独标明，点开直达 daily.lingyi.tools，入口不带外链箭头。' },
      { type: '优化', color: 'text-blue-500', text: '博客迁到 Cloudflare Pages 静态托管，域名和阅读体验不变，仍在 Notion 发布。' },
    ],
  },
  {
    version: 'v2.5.1', date: '2026-12-04', title: '双语标签筛选与手机订阅',
    changes: [
      { type: '修复', color: 'text-red-500', text: '切换中英文时保留标签筛选，之前收藏的标签链接仍可打开。' },
      { type: '优化', color: 'text-blue-500', text: '文章正文去掉外链箭头，手机页脚可直接打开 RSS 订阅。' },
    ],
  },
  {
    version: 'v2.4.1',
    date: '2026-11-27',
    title: '评论区加载态与网络不可达兜底提示',
    changes: [
      { type: '优化', color: 'text-blue-500', text: '文章评论区加载中展示轻量提示，超时或网络受限时提供一键重试与 GitHub Discussions 跳转入口' },
    ]
  },
  {
    version: 'v2.4.0',
    date: '2026-11-27',
    title: '文章页接入 Giscus 评论系统（GitHub Discussions）',
    changes: [
      { type: '新增', color: 'text-green-500', text: '文章末尾接入基于 GitHub Discussions 的 Giscus 评论区，中英文文章共享同一条讨论并支持表情互动' },
      { type: '优化', color: 'text-blue-500', text: '提前 3 屏预加载评论区并在登录回跳时自动锚定位置，兼顾首屏速度与互动体验' },
      { type: '优化', color: 'text-blue-500', text: '定制深浅色双主题皮肤，跟随站内暗黑模式实时切换，并支持通过 Notion 配置开关评论区' },
    ]
  },
  {
    version: 'v2.3.3',
    date: '2026-11-25',
    title: '站点图标与社交分享图升级',
    changes: [
      { type: '优化', color: 'text-blue-500', text: '浏览器标签页与手机桌面图标焕新为深浅色自适应的极简印记，小尺寸下更清晰居中' },
      { type: '优化', color: 'text-blue-500', text: '微信与 X 分享卡片封面图升级为深墨夜读版，并补齐移动端主屏配置' },
      { type: '修复', color: 'text-red-500', text: '修复首页分享时未正确读取默认封面图的问题' },
    ]
  },
  {
    version: 'v2.3.2',
    date: '2026-11-03',
    title: '内容分型加固：非文章内容不再混进文章流',
    changes: [
      { type: '优化', color: 'text-blue-500', text: '文章列表、相关推荐与订阅只收真正的文章和公告，页面与配置类内容各有专属位置，不再互相混入' },
      { type: '新增', color: 'text-green-500', text: '首页顶部公告条改由 Notion 配置驱动，改字不用再动代码' },
      { type: '优化', color: 'text-blue-500', text: '关于页的小节标题多认了几个常用说法，改标题时版式更不容易掉' },
      { type: '优化', color: 'text-blue-500', text: '关于页格式变宽容：小节靠标题末尾的标记识别、标题文字随便改，项目可以一个小标题写一个，联系方式改在配置里维护' },
    ]
  },
  {
    version: 'v2.3.1',
    date: '2026-11-03',
    title: '修复关于页被误算成文章',
    changes: [
      { type: '修复', color: 'text-red-500', text: '关于页此前被误列进文章索引、首页最近文章与 RSS，现已排除，文章计数恢复准确' },
    ]
  },
  {
    version: 'v2.3.0',
    date: '2026-11-01',
    title: '关于页全面更新：中英文新稿与结构化数据',
    changes: [
      { type: '优化', color: 'text-blue-500', text: '关于页中英文正文全面重写：个人介绍、运营项目、写作、社群与教学、经历按现行情况更新' },
      { type: '新增', color: 'text-green-500', text: '关于页加入 Person 与 FAQ 结构化数据，让搜索引擎和 AI 更准确地理解凌一是谁' },
      { type: '优化', color: 'text-blue-500', text: '联系邮箱更新为 lingyi@lingyi.me，项目名可直接点开官网或代码仓库' },
    ]
  },
  {
    version: 'v2.2.0',
    date: '2026-10-31',
    title: '邮件订阅全面升级：周报、双重确认与一键退订',
    changes: [
      { type: '新增', color: 'text-green-500', text: '每周一 08:00 发送本周更新汇总邮件，一封看全一周' },
      { type: '新增', color: 'text-green-500', text: '订阅双重确认 + 欢迎邮件，防止恶意刷名单' },
      { type: '新增', color: 'text-green-500', text: '邮件一键退订，退订状态实时同步' },
      { type: '优化', color: 'text-blue-500', text: '邮件模板重写：品牌头、封面图、暗色适配与纯文本版本' },
      { type: '优化', color: 'text-blue-500', text: '退信与投诉自动记录，发送数据可追溯' },
    ]
  },
  {
    version: 'v2.1.1',
    date: '2026-10-31',
    title: '订阅页与暗色模式修复',
    changes: [
      { type: '修复', color: 'text-red-500', text: '修复暗色模式下文章正文与背景不变暗的问题' },
      { type: '修复', color: 'text-red-500', text: '修复订阅页「文章」和「订阅」同时高亮的问题' },
    ]
  },
  {
    version: 'v2.1.0',
    date: '2026-10-31',
    title: '订阅体验升级：邮件订阅与 RSS 完善',
    changes: [
      { type: '新增', color: 'text-green-500', text: '邮件订阅：留下邮箱，新文章发布时自动通知' },
      { type: '新增', color: 'text-green-500', text: 'RSS 订阅地址一键复制' },
      { type: '优化', color: 'text-blue-500', text: '导航「订阅」改为订阅引导页，不再直接打开 XML' },
      { type: '优化', color: 'text-blue-500', text: '全站页面支持 RSS 自动发现，阅读器输入域名即可识别' },
      { type: '优化', color: 'text-blue-500', text: 'Feed 元数据完善：站点名称、简介与最后更新时间' },
    ]
  },
  {
    version: 'v2.0.1',
    date: '2026-09-28',
    title: '双语界面一致性与联系体验修正',
    changes: [
      { type: '优化', color: 'text-blue-500', text: '统一首页、文章索引、关于、搜索和页脚的中英文栏目名称' },
      { type: '新增', color: 'text-green-500', text: '微信号支持点击复制，并提供复制结果提示' },
      { type: '优化', color: 'text-blue-500', text: '调整关于页分隔线与间距，减少多余的视觉层级' },
    ]
  },
  {
    version: 'v2.0.0',
    date: '2026-09-28',
    title: '全站视觉更新与中英文支持',
    changes: [
      { type: '新增', color: 'text-green-500', text: '全站中英文切换，文章可直接切换到对应英文版本' },
      { type: '改版', color: 'text-purple-500', text: '重新设计首页，加入当前项目、内容分类、编辑精选和最近文章' },
      { type: '优化', color: 'text-blue-500', text: '统一文章、博客、关于、搜索及底部区域的视觉样式' },
      { type: '优化', color: 'text-blue-500', text: '正文恢复原版单栏阅读结构，保留原有内容、图片、标签和分享功能' },
      { type: '修复', color: 'text-red-500', text: '修复中英文文章及搜索结果跳回预览地址的问题' },
    ]
  },
  {
    version: 'v1.3.0',
    date: '2025-11-08',
    title: '字体加载优化与部署配置改进',
    changes: [
      { type: '修复', color: 'text-red-500', text: '修复移动端字体加载失败问题' },
      { type: '优化', color: 'text-blue-500', text: '切换字体 CDN 从 Google Fonts 到 jsDelivr' },
      { type: '优化', color: 'text-blue-500', text: '使用 CSS 变量统一管理字体配置' },
      { type: '修复', color: 'text-red-500', text: '修复 Vercel 多区域部署配置兼容性' },
      { type: '新增', color: 'text-green-500', text: '新增技术问题解决方案文档' },
    ]
  },
  {
    version: 'v1.2.0',
    date: '2025-11-05',
    title: '项目结构优化与功能改进',
    changes: [
      { type: '修复', color: 'text-red-500', text: 'Callout 块子内容不显示问题' },
      { type: '优化', color: 'text-blue-500', text: 'Callout 块样式间距' },
      { type: '维护', color: 'text-gray-500', text: '重组文档结构,配置 lingyi.bio 域名' },
    ]
  },
  {
    version: 'v1.1.0',
    date: '2025-10-25',
    title: '核心功能完善',
    changes: [
      { type: '新增', color: 'text-green-500', text: '文章置顶功能' },
      { type: '新增', color: 'text-green-500', text: '网站公告系统' },
      { type: '优化', color: 'text-blue-500', text: '深色模式和缓存策略' },
    ]
  },
  {
    version: 'v1.0.0',
    date: '2025-09-28',
    title: '初始版本发布',
    changes: [
      { type: '新增', color: 'text-green-500', text: 'Next.js 15 + Notion API 集成' },
      { type: '新增', color: 'text-green-500', text: '21 种 Notion 块类型支持' },
      { type: '新增', color: 'text-green-500', text: '全文搜索、标签系统、RSS 订阅' },
    ]
  }
];

const englishChangelogData = [
  {
    version: 'v2.6.1', date: '2026-12-28', title: 'Weekly digest dates and article links',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'Scheduled posts stay out of digest and welcome emails until publication. Each article link is checked before sending.' },
      { type: 'Improve', color: 'text-blue-500', text: 'Monday’s digest covers the previous Monday through Sunday. The subject shows the dates and number of articles in the email.' },
    ],
  },
  {
    version: 'v2.6.0', date: '2026-12-24', title: 'Daily Unknown in the nav, blog moves to Cloudflare',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'The top navigation now links to Daily Unknown, one short piece a day about something you may not know, with sources for facts and speculation clearly marked, at daily.lingyi.tools, with no external-link arrow on the nav entry.' },
      { type: 'Improve', color: 'text-blue-500', text: 'The blog now runs on Cloudflare Pages static hosting. Same domain, same reading experience, still published from Notion.' },
    ],
  },
  {
    version: 'v2.5.1', date: '2026-12-04', title: 'Bilingual tag filters and mobile RSS',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'Tag filters carry over when switching languages. Existing tag bookmarks still work.' },
      { type: 'Improve', color: 'text-blue-500', text: 'Article links now use a simple underline. The mobile footer includes an RSS subscription link.' },
    ],
  },
  {
    version: 'v2.4.1', date: '2026-11-27', title: 'Comment loading indicator and network fallback',
    changes: [
      { type: 'Improve', color: 'text-blue-500', text: 'Added a subtle loading indicator and a retry / GitHub Discussions fallback link when giscus.app is unreachable' },
    ],
  },
  {
    version: 'v2.4.0', date: '2026-11-27', title: 'Article comments powered by Giscus (GitHub Discussions)',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Added Giscus comments at the end of articles, sharing one GitHub Discussion across Chinese and English versions' },
      { type: 'Improve', color: 'text-blue-500', text: 'Preload comments three viewports ahead and pin the comment box after GitHub sign-in redirects' },
      { type: 'Improve', color: 'text-blue-500', text: 'Added custom light and dark themes synced in real time with the site theme toggle, plus a Notion config switch' },
    ],
  },
  {
    version: 'v2.3.3',
    changes: [
      { type: 'Improve', color: 'text-blue-500', text: 'Refreshed browser tab and home-screen icons with a crisp, light/dark-adaptive serif mark' },
      { type: 'Improve', color: 'text-blue-500', text: 'Updated the social share preview card to a dark editorial layout and added a web app manifest' },
      { type: 'Fix', color: 'text-red-500', text: 'Fixed the homepage not emitting the default Open Graph image tag when shared' },
    ],
  },
  {
    version: 'v2.3.2', date: '2026-11-03', title: 'Content-type hardening: non-article content stays out of the article flow',
    changes: [
      { type: 'Improve', color: 'text-blue-500', text: 'Article lists, related posts and RSS now only include real posts and announcements; pages and config records stay in their own places' },
      { type: 'Add', color: 'text-green-500', text: 'The homepage announcement bar is now driven by a Notion config record, no code change needed to update it' },
      { type: 'Improve', color: 'text-blue-500', text: 'The About format is more forgiving: sections are recognized by a trailing marker so headings can be renamed freely, projects can be written one per subheading, and contact details are maintained in config' },
      { type: 'Improve', color: 'text-blue-500', text: 'The About page now recognizes a few common alternative section titles, so renaming a heading is less likely to break its layout' },
    ],
  },
  {
    version: 'v2.3.1', date: '2026-11-03', title: 'Fix: About page no longer counted as an article',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'The About page was mistakenly listed in the article index, the homepage latest posts and RSS; it is now excluded and the article count is accurate again' },
    ],
  },
  {
    version: 'v2.3.0', date: '2026-11-01', title: 'About page overhaul: new copy in both languages, plus structured data',
    changes: [
      { type: 'Improve', color: 'text-blue-500', text: 'Rewrote the About page in Chinese and English: introduction, projects, writing, community and teaching, and background, all brought up to date' },
      { type: 'Add', color: 'text-green-500', text: 'Added Person and FAQ structured data so search engines and AI can describe LingYi accurately' },
      { type: 'Improve', color: 'text-blue-500', text: 'Contact email updated to lingyi@lingyi.me, and project names now link straight to their sites or repos' },
    ],
  },
  {
    version: 'v2.2.0', date: '2026-10-31', title: 'Newsletter overhaul: weekly digest, double opt-in, one-click unsubscribe',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Weekly digest email every Monday 08:00 (UTC+8) covering the past week\u2019s posts' },
      { type: 'Add', color: 'text-green-500', text: 'Double opt-in with a welcome email to block fake subscriptions' },
      { type: 'Add', color: 'text-green-500', text: 'One-click unsubscribe with real-time sync back to the subscriber list' },
      { type: 'Improve', color: 'text-blue-500', text: 'Rebuilt email template: brand header, cover images, dark mode and plain-text version' },
      { type: 'Improve', color: 'text-blue-500', text: 'Bounces and spam complaints are now logged for every send' },
    ],
  },
  {
    version: 'v2.1.1', date: '2026-10-31', title: 'Subscribe page and dark mode fixes',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'Fixed the article body and background not switching to dark mode' },
      { type: 'Fix', color: 'text-red-500', text: 'Fixed Articles and Subscribe both showing the active underline on the subscribe page' },
    ],
  },
  {
    version: 'v2.1.0', date: '2026-10-31', title: 'Subscription upgrades: email updates and RSS polish',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Email subscription — get notified when new posts go live' },
      { type: 'Add', color: 'text-green-500', text: 'One-click copy for the RSS feed URL' },
      { type: 'Improve', color: 'text-blue-500', text: 'The subscribe nav item now opens the subscription guide instead of the raw XML feed' },
      { type: 'Improve', color: 'text-blue-500', text: 'RSS auto-discovery on every page, so readers can subscribe by domain alone' },
      { type: 'Improve', color: 'text-blue-500', text: 'Refined feed metadata: site name, description, and last build date' },
    ],
  },
  {
    version: 'v2.0.1', date: '2026-09-28', title: 'Bilingual UI consistency and contact improvements',
    changes: [
      { type: 'Improve', color: 'text-blue-500', text: 'Unified localized section labels across the homepage, archive, about, search, and footer' },
      { type: 'Add', color: 'text-green-500', text: 'Added one-click WeChat ID copying with result feedback' },
      { type: 'Improve', color: 'text-blue-500', text: 'Refined dividers and spacing on the about page to reduce visual clutter' },
    ],
  },
  {
    version: 'v2.0.0', date: '2026-09-28', title: 'Site-wide visual refresh and bilingual support',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Added Chinese and English switching with matching article translations' },
      { type: 'Redesign', color: 'text-purple-500', text: 'Redesigned the homepage with current projects, categories, editor\'s picks, and recent posts' },
      { type: 'Improve', color: 'text-blue-500', text: 'Unified the visual language across articles, archive, about, search, and footer pages' },
      { type: 'Improve', color: 'text-blue-500', text: 'Restored the original single-column article layout while preserving content, images, tags, and sharing' },
      { type: 'Fix', color: 'text-red-500', text: 'Fixed article and search links incorrectly pointing to preview routes' },
    ],
  },
  {
    version: 'v1.3.0', date: '2025-11-08', title: 'Font loading and deployment improvements',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'Fixed font loading on mobile devices' },
      { type: 'Improve', color: 'text-blue-500', text: 'Moved the font CDN from Google Fonts to jsDelivr' },
      { type: 'Improve', color: 'text-blue-500', text: 'Centralized font settings with CSS variables' },
      { type: 'Fix', color: 'text-red-500', text: 'Fixed Vercel multi-region deployment compatibility' },
      { type: 'Add', color: 'text-green-500', text: 'Added technical troubleshooting documentation' },
    ],
  },
  {
    version: 'v1.2.0', date: '2025-11-05', title: 'Project structure and feature improvements',
    changes: [
      { type: 'Fix', color: 'text-red-500', text: 'Fixed missing nested content in callout blocks' },
      { type: 'Improve', color: 'text-blue-500', text: 'Improved callout spacing' },
      { type: 'Maintain', color: 'text-gray-500', text: 'Reorganized documentation and configured lingyi.bio' },
    ],
  },
  {
    version: 'v1.1.0', date: '2025-10-25', title: 'Core features completed',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Pinned articles' },
      { type: 'Add', color: 'text-green-500', text: 'Site announcements' },
      { type: 'Improve', color: 'text-blue-500', text: 'Dark mode and caching strategy' },
    ],
  },
  {
    version: 'v1.0.0', date: '2025-09-28', title: 'Initial release',
    changes: [
      { type: 'Add', color: 'text-green-500', text: 'Next.js 15 and Notion API integration' },
      { type: 'Add', color: 'text-green-500', text: 'Support for 21 Notion block types' },
      { type: 'Add', color: 'text-green-500', text: 'Full-text search, tags, and RSS' },
    ],
  },
];

export default function ChangelogSection({ variant = 'default', locale = 'zh' }: { variant?: 'default' | 'optimized'; locale?: OptimizedLocale }) {
  const [isOpen, setIsOpen] = useState(false);

  if (variant === 'optimized') {
    const en = locale === 'en';
    const entries = en ? englishChangelogData : changelogData;
    const latestEntry = entries[0];

    return (
      <section className={previewStyles.changelogSection} aria-labelledby="optimized-changelog-title">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={previewStyles.changelogToggle}
          aria-expanded={isOpen}
          aria-controls="optimized-changelog-content"
        >
          <span className={previewStyles.changelogHeading}>
            <span className={previewStyles.kicker}>{en ? 'CHANGELOG' : '更新日志'}</span>
            <span id="optimized-changelog-title" className={previewStyles.changelogTitle}>{en ? 'A record of site releases' : '网站的版本记录'}</span>
            <span className={previewStyles.changelogSummary}>
              {en ? `Last updated ${latestEntry.date} · ${entries.length} releases` : `最近更新 ${latestEntry.date} · ${entries.length} 个版本`}
            </span>
          </span>
          <span className={`${previewStyles.changelogAction} ${isOpen ? previewStyles.changelogActionOpen : ''}`}>
            {isOpen ? (en ? 'Collapse' : '收起') : (en ? 'View all' : '展开全部')}
            <span aria-hidden="true">+</span>
          </span>
        </button>

        <div
          id="optimized-changelog-content"
          className={`${previewStyles.changelogBody} ${isOpen ? previewStyles.changelogOpen : ''}`}
          aria-hidden={!isOpen}
        >
          <div className={previewStyles.changelogBodyInner}>
            <div className={previewStyles.changelogList}>
              {entries.map((entry) => (
                <article key={entry.version} className={previewStyles.changelogEntry}>
                  <div className={previewStyles.changelogVersion}>
                    <strong>{entry.version}</strong>
                    <time dateTime={entry.date}>{entry.date}</time>
                  </div>
                  <h3>{entry.title}</h3>
                  <ul>
                    {entry.changes.map((change, changeIndex) => (
                      <li key={changeIndex}>
                        <span data-change-type={change.type}>{change.type}</span>
                        <span>{change.text}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="border-t border-gray-200 dark:border-gray-700 pt-12">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between group"
      >
        <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 group-hover:text-gray-700 dark:group-hover:text-gray-300 transition-colors">
          CHANGELOG
        </h2>
        <span className={`text-gray-400 group-hover:text-gray-600 dark:group-hover:text-gray-300 transition-all duration-200 ${isOpen ? 'rotate-180' : ''}`}>
          ▼
        </span>
      </button>

      <div
        className={`overflow-hidden transition-all duration-300 ease-in-out ${
          isOpen ? 'max-h-[2000px] opacity-100 mt-6' : 'max-h-0 opacity-0'
        }`}
      >
        <div className="space-y-8">
          {changelogData.map((entry) => (
            <div key={entry.version}>
              <div className="flex items-baseline gap-3 mb-3">
                <span className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {entry.version}
                </span>
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {entry.date}
                </span>
              </div>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
                {entry.title}
              </p>
              <ul className="space-y-2 text-sm">
                {entry.changes.map((change, changeIndex) => (
                  <li key={changeIndex} className="flex items-start gap-2">
                    <span className={`${change.color} font-medium`}>
                      {change.type}
                    </span>
                    <span className="text-gray-700 dark:text-gray-300">
                      {change.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
