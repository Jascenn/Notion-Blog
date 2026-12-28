# lib/
> L2 | Parent: ../../AGENTS.md

- `notion.ts`：Notion 文章读取、转换与只读预览。列表和详情共用 Worker 的 `release.js` 判断发布时间。
- `notion-document.ts`：分页读取原生块树，保留富文本与属性值。
- `notion-document.test.ts`：验证空行、样式、分页、嵌套与失败反馈。
- `preview.ts`：聚合受保护的校对快照与元数据索引。
- `preview-embed.ts`：单篇只读嵌入凭据与共享 CSP。
- `preview-embed.test.ts`：父源、签名、有效期和路径范围回归。
- `notion-image.ts`：Notion 签名图片地址与图片代理 URL。
- `image-optimizer.ts`：图片尺寸与缓存参数优化。
- `about-format.ts`：关于页分节与项目条目解析。
- `about-format.test.ts`：关于页结构解析回归。
- `blog-tags.ts`：标签键与中英文名称映射；统一生成文章标签网址并解析旧链接。
- `optimized-i18n.ts`：优化版中英文路由与文章本地化。
- `post-type.ts`：文章类型白名单与保留 slug 判定。
- `post-type.test.ts`：非文章记录隔离回归。
- `giscus.ts`：评论配置、主题与失败回退地址。
- `giscus.test.ts`：评论配置与回跳参数回归。
- `logger.ts`：统一日志接口。
- `kv.ts`：文章阅读计数存取。
- `site.ts`：RSS 内容类型常量。
- `slugifyHeading.ts`：标题锚点生成。
- `subscribe.ts`：订阅名单与确认状态读写。
- `newsletter.tsx`：邮件签名、发送记录与摘要投递。
- `emails/`：事务邮件与摘要邮件组件。
- `analytics-export.mjs`：分析数据导出。
- `analytics-sync.mjs`：分析数据采集与 Notion 同步。
- `analytics-sync.test.mjs`：分析同步回归。

[PROTOCOL]: Update this header on change, then check AGENTS.md
