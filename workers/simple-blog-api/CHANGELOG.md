# Changelog — simple-blog-api

## v20 (2026-12-28)

- 修正纯日期文章的构建时间，统一按北京时间 19:00 判断到期。
- 周刊按上一个完整自然周选稿。周刊和欢迎邮件仅推荐通过在线验证的文章。
- 新增周刊、订阅确认及跨年调度回归测试，并接入 CI。

## v19 (2026-12-24)

- **自动构建策略升级（`trailing-debounce-v2`）**
  - `src/scheduler.js`：由「10 分钟前沿冷却」改为「尾部静默防抖 + 优先级分层」：
    - 新文章发布 / 取消发布 / 修改 Slug / 定时发布到点（`publish`）：最后一次变更后静默满 `6` 分钟合并触发；
    - 已发布老文章普通修改（`edit`）：最后一次变更后静默满 `18` 分钟合并触发，最长等待 `60` 分钟兜底；
    - 未来定时发布文章在到点前编辑正文不再提前触发构建；
    - 每日构建计数从 UTC 切换为北京时间（`Asia/Shanghai`）自然日，分层限额为普通编辑 `6` 次/天、新文发布与手动 flush `12` 次/天；
    - 新增批量维护控制逻辑：`pauseAutoBuild`（默认 `120` 分钟自动过期）、`flushBuildNow`（清暂停锁、先同步基线防二次误建再立刻触发 1 次构建）、`getBuildStatus`。
  - **KV 写额度保护**：无内容变化轮询保持 `0` 次 KV 写操作；脏状态与轮询基线均合并为单 JSON 键（`build_dirty`、`poll_baseline`），并兼容平滑承接旧键。
  - `src/index.js`：
    - 收紧 `isBlogEvent`（修复缺 `parent` 默认放行与非 `page.*` 事件漏入问题）；
    - 新增 `classifyWebhookPageEvent`，自动忽略纯草稿与未来定时文章事件（`0` 次 KV 写），精准标注 `new-post` / `slug-changed` / `unpublish` / `edit`；
    - 复用 `CRON_SECRET` 鉴权新增运维路由：`GET /api/cron/build-status`、`POST /api/cron/build-pause`、`POST /api/cron/build-flush`；
    - `/api/health` 新增 `schedulerPolicy: "trailing-debounce-v2"` 标识。
- **同步与验证**
  - 完整归档现网 12 个 ES Module 源文件、单测与脱敏示例配置至博客仓库 `workers/simple-blog-api/`。
