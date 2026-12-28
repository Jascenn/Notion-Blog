# RSS 订阅与邮件订阅系统设计

## 1. 背景与需求

博客需要完整的读者触达能力：RSS 面向技术读者（零成本、无隐私负担），邮件订阅面向普通读者（主动触达、可沉淀名单）。

## 2. RSS 层

### 2.1 Feed 输出（`src/app/rss.xml/route.ts`）

* 从 `getPostsOnly()` 拉取文章生成 RSS 2.0 XML。
* 频道标题/描述使用站点名称与简介（不要用 URL 当标题，阅读器里观感差）。
* 输出 `lastBuildDate`；`revalidate = 3600` + `s-maxage=3600` 缓存。

### 2.2 自动发现（易踩坑）

Next.js 的 metadata 是**按段浅合并**：子页面只要导出自己的 `alternates`，就会整体覆盖 root layout 的 `alternates.types`，导致 `<link rel="alternate" type="application/rss+xml">` 在文章页消失。

**解法**：`src/lib/site.ts` 导出共享常量 `RSS_ALTERNATE_TYPES`，每个有 `alternates` 的页面显式展开它。排查方法：直接查页面 HTML 里有没有 `rss+xml` link，不要只看 layout 代码。

### 2.3 订阅引导页（`/rss`）

* 展示 Feed 地址 + 一键复制按钮（`RssFeedUrl.tsx`）。
* 导航「订阅」必须指向引导页而不是裸 XML。

## 3. 邮件订阅层

### 3.1 收名单（双重确认，`/api/subscribe` + `workers/simple-blog-api/src/subscribe.js`）

* 邮箱正则校验 + 同 IP 每分钟 5 次限流 + Notion 查重。
* 订阅名单存 Notion（Email title + 状态 select：待确认 / 已订阅 / 已退订）。
* 双重确认（Double Opt-in）：订阅先落「待确认」并发确认邮件（HMAC token 链接，`NEWSLETTER_TOKEN_SECRET` 签名，回退 `CRON_SECRET`），`GET /api/subscribe/confirm` 确认后置「已订阅」并发欢迎邮件（从最近三篇到期文章中挑选通过链接检查的文章，并附 RSS 地址）。
* Notion API 不允许在 workspace 顶级建库：需要先把某个页面共享给集成，再用 `NOTION_SUBSCRIBERS_PARENT_PAGE_ID` 让接口**首次调用时自动建库**，或用 `NOTION_SUBSCRIBERS_DATABASE_ID` 显式指定（生产推荐后者，避免首请求变慢）。

### 3.2 周刊选稿与发信

* Cloudflare Worker 每周一北京时间 08:00 起执行 `newsletter-job.js`。期号仍为 `digest-发信周一日期`，按 Notion 发送记录去重。
* 默认取上周一 00:00 至本周一 00:00 前的中文文章，排除公告。`NEWSLETTER_DIGEST_DAYS` 可调整天数。邮件按实际区间和通过检查的篇数生成。
* `release.js` 统一判断发布时间。仅填日期时按北京时间 19:00 生效。定时任务还需等待轮询、防抖和静态部署完成。
* `blog.js` 在发送前请求文章，每个地址最多等待 5 秒。只接受 HTTP 200、HTML 类型、规范地址符合预期的页面，不跟随跳转。
* 部分链接失败时只发送通过检查的文章，同一期不再补发。所有链接失败时不发信、不记账，周一 08:00 至 11:55 可随定时任务重试。没有候选文章时跳过。

* Resend API 发信，**逐人发送**而非 bcc 批量：现有 Resend key 仅 Sending access，退订链接需要按收件人个性化（Gmail/Yahoo 合规）。
* 一键退订：邮件带 `List-Unsubscribe` / `List-Unsubscribe-Post`（RFC 8058）头，正文页脚个性化退订链接 → `/api/unsubscribe` 确认页 → Notion 置「已退订」。
* `RESEND_API_KEY` 未配置时 cron 直接返回 skipped，不影响部署。

### 3.3 投递监控（`/api/webhooks/resend`）

* Resend webhook（Svix 签名校验，`RESEND_WEBHOOK_SECRET`）订阅 `contact.updated`（退订同步）、`email.bounced` / `email.complained`（写 Notion 发送记录，键：`事件:收件人:email_id`）。
* 事件 payload 结构差异见下方踩坑表。

### 3.4 邮件模板

`workers/simple-blog-api/src/newsletter.js` 输出 HTML 与纯文本。默认主题为「凌一 newsletter｜上周 N 篇更新（日期区间）」。预览摘要、正文和标题使用同一份文章列表。

## 4. 踩坑记录

| 问题 | 原因 | 解法 |
|------|------|------|
| 定时文章提前进入周刊，读者打开 404 | 周刊只检查日期下限，构建与博客对纯日期的解释不同 | 共用发布时间，按完整周期筛选，并核对线上文章地址 |
| 文章页没有 RSS 发现链接 | 子页面 metadata 覆盖 layout | 共享常量逐页展开 |
| Notion 401 | dotenv 默认只读 `.env`，项目配置在 `.env.local` | `dotenv.config({ path: '.env.local' })` |
| Notion 无法建库 | 集成权限里没有页面，且 workspace 顶级建库不支持 | 用户共享页面 + API 自动建库 |
| 暗色模式导航变暗正文不变 | Tailwind v4 `dark:` 默认跟随系统偏好 | `@custom-variant dark (&:where(.dark, .dark *))` |
| 订阅页双高亮 | `isArticle` 把不在排除清单的路径都当文章 | 排除 `/rss*` |
| Vercel Cron 鉴权一直失败 | 生产 `CRON_SECRET` 是空字符串；`vercel env pull` 默认只拉 development | 更新为真实密钥并重新部署；pull 时加 `--environment production` |
| 真实 bounced 事件被 webhook 忽略 | Resend 真实 `email.bounced`/`email.complained` payload 没有 `data.email`，收件人在 `data.to[0]` | `route.ts` 取 `data.email || data.to[0]` 回退，messageId 用 `email_id || message_id` |
| 本地验证 webhook 返回 403 | Cloudflare 拦截部分非浏览器 UA | 测试请求带 `User-Agent: Svix-Webhooks/1.0` |
| 邮件字体和网站不一致 | Gmail/Outlook 剥离 `<style>` 内 `@import`，无法加载 webfont | 字体栈兜底苹方/雅黑；Apple Mail 系列可正常加载，视为预期差异 |

## 5. 验证清单

1. `/rss.xml` 返回 200 且含 `lastBuildDate`。
2. 文章页 head 有 `application/rss+xml` link。
3. 订阅 → Notion 出现记录；重复提交返回 `duplicate: true`。
4. 深色/浅色两种系统偏好下分别截图检查正文与订阅页。
5. cron 手动触发（带 `Authorization: Bearer $CRON_SECRET`）确认 skipped/sent 状态。
6. webhook：正确签名返回 200 且事件落发送记录，伪造签名返回 401；测试后归档 Notion 测试行。
