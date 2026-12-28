# simple-blog-api

`lingyi.me` 博客迁移至 Cloudflare Pages 静态托管后的配套接口与调度 Worker（纯 ES Modules JavaScript，零构建依赖）。

## 目录结构

- `src/index.js`：HTTP 路由入口（`/api/health`、`/api/views/*`、`/api/subscribe*`、`/api/unsubscribe`、`/api/notion-image`、`/api/webhooks/resend`、`/api/notion-webhook`、`/api/preview*`、`/preview*`、`/api/cron/*`）与 `scheduled` 入口。
- `src/scheduler.js`：自动构建防抖调度（`trailing-debounce-v2`）、Notion 轮询兜底、每日 analytics 与每周 newsletter 分发。
- `src/release.js`：博客、校对、构建、周刊与欢迎邮件共用。纯日期按北京时间 19:00 生效，有时区的时间按原值生效。
- `src/blog.js` / `src/notion.js`：Notion REST API 封装与已发布文章查询口径。
- `src/preview.js` / `src/preview-pages.js` / `src/preview-markdown.js`：受 `PREVIEW_SECRET` 与单篇嵌入凭据保护的三源只读校对预览。
- `src/subscribe.js` / `src/newsletter.js` / `src/newsletter-job.js`：双重确认邮件订阅与周刊推送。
- `src/analytics.js`：每日 Umami 数据同步到 Notion。
- `src/crypto-util.js`：HMAC 签名、常量时间比较与 HTML 转义工具。
- `tests/`：基于 Node 内置测试框架的调度与路由单元测试。
- `wrangler.jsonc.example`：脱敏配置示例（不含真实账户 ID、KV ID 或密钥）。

## 自动构建策略（`trailing-debounce-v2`）

单 Cron `*/5 * * * *` 驱动，遵循「轮询默认只读、仅变化时写 KV、尾部静默防抖合并构建」原则：

| 场景 | 优先级 | 防抖规则 | 北京时间自然日上限 |
| --- | --- | --- | --- |
| 新文章发布 / 取消发布 / 改 Slug / 定时发布到点 | `publish` | 最后一次变更后静默满 `6` 分钟合并触发 | `12` 次/天 |
| 已发布老文章普通编辑 / 元数据整理 | `edit` | 最后一次变更后静默满 `18` 分钟触发（最长等待 `60` 分钟兜底） | `6` 次/天 |
| 纯草稿页面 / 未来定时未到点文章 | 忽略 | 直接丢弃，**0 次 KV 写** | — |
| 批量维护期（`build-pause`） | 暂停 | 只累计脏标记不构建，默认 `120` 分钟自动解除 | — |

额外保护：
- **最小构建间隔**：两次构建间至少间隔 `10` 分钟。
- **Webhook 噪音过滤**：忽略非 `page.*` 事件、缺 `parent` 事件、非博客库事件与草稿/未到点定时文章事件。
- **KV 免费档写额度护栏**：无内容变更轮询严格 `0` 次 KV 写操作；状态合并存单 JSON 键（`build_dirty`、`poll_baseline`、`build_pause`）。

## 批量修改控制接口（`CRON_SECRET` Bearer 鉴权）

- `GET /api/cron/build-status`：查询暂停状态、脏标记、预计下次构建时间、今日已建次数与基线文章数。
- `POST /api/cron/build-pause`：批量改规则前调用，可传 `{ "minutes": 120, "reason": "batch-edit" }`（传 `{ "resume": true }` 可提前解除）。
- `POST /api/cron/build-flush`：批量修改收尾时调用，自动清除暂停锁、先同步轮询基线（防下轮 Cron 误判二次构建）再立刻触发 `1` 次构建。

## 本地测试

在 `workers/simple-blog-api/` 下运行：

```bash
npm test
```

`tests/newsletter.test.js` 使用真实模板和调度代码，模拟网络与 KV。运行时不会实际发信。周刊选稿、补跑与去重见[邮件订阅设计](../../docs/solutions/rss-email-subscription.md#3-邮件订阅层)。

## 部署注意事项

- 部署前读取生产环境的完整绑定清单（本次核对共 `20` 项）（含 `BLOG_STATE` KV 与多项 `secret_text`），通过 REST API 上传新版本时必须为所有既有 binding 设置 `type: "inherit"`，避免覆盖丢失。
- 变更前务必先比对现网线上版本与本地源码，避免本地落后导致回退。
