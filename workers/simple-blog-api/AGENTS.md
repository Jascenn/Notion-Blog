# simple-blog-api
> L2 | 上级 ../../AGENTS.md

- `src/index.js` 分发 HTTP 和定时事件。订阅确认后只推荐验证通过的文章。
- `src/release.js` 为静态站和 Worker 提供纯时间函数，保持无运行时依赖。
- `src/blog.js` 过滤到期文章并检查公开页面。`src/notion.js` 负责 Notion API。
- `src/scheduler.js` 轮询、调度构建和周刊。`src/analytics.js` 执行分析同步。
- `src/newsletter-job.js` 选稿和按期去重。`src/newsletter.js` 渲染、投递并记录。
- `src/subscribe.js` 维护订阅状态。`src/crypto-util.js` 提供签名工具。
- `src/preview.js` 处理校对请求。`src/preview-pages.js` 与 `src/preview-markdown.js` 渲染预览。
- `tests/index.test.js`、`tests/scheduler.test.js`、`tests/newsletter.test.js` 分别覆盖接口、调度与周刊。
- `tests/register-stub.mjs` 与 `tests/stub-loader.mjs` 提供可选的模块替身。默认测试使用真实模板。

[PROTOCOL]: Update this header on change, then check AGENTS.md
