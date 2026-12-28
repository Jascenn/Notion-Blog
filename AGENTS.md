# LingYi 博客

Next.js 15 + React 19 + TypeScript + Notion API。

## 目录边界

- `src/app/`：公开页面与受保护的预览路由。
- `src/components/`：博客渲染与校对交互。
- `src/components/preview/`：校对组件，见本目录 AGENTS.md。
- `src/lib/notion.ts`：Notion 读取与正文转换的唯一入口。
- `src/lib/preview.ts`：聚合校对快照与元数据列表。
- `src/lib/notion-document.ts`：读取原生块与页面属性，不转 Markdown。
- `src/lib/preview-embed.ts`：工作台受限嵌入认证与 CSP。
- `scripts/`：Notion 内容同步与数据维护。
- `workers/simple-blog-api/`：Cloudflare 接口与自动构建防抖调度 Worker（纯 ES Modules，零构建依赖）。
- `workers/simple-blog-api/src/release.js`：静态博客与 Worker 共用的发布规则。仅填日期时按北京时间 19:00 生效。

## 校对约束

- 校对入口放在工作台「写作 → 博客文章」。公开博客页面只展示读者功能。

- 预览门禁只接受服务端 Bearer 或单篇短期凭据。长期密钥不进入网址或浏览器 Cookie。
- 预览不得进入 sitemap 或搜索索引。
- 工作台只接收元数据和 slug。
- Notion 仿真使用原生内容块，明确标记为只读预览。
- 开发服务的脚本和样式使用独立资源网址并禁止缓存。
- 校对页同步滚动由页面内置 Hook 完成。
- 同步以正文为范围，不包含 Notion 属性；用户可校准两栏起点。
- 工作台内嵌只传 slug；凭据限定父源、单篇文章和两小时有效期。
- 内嵌路径不依赖第三方 Cookie，过期后由工作台重新加载。
- 修改 TypeScript 后运行类型检查与定向 ESLint。
- 发布与提交按用户当次授权执行。

[PROTOCOL]: Update this header on change, then check AGENTS.md
