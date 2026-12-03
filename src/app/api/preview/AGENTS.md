# api/preview/
> L2 | Parent: ../../../../AGENTS.md

- `posts/route.ts`：受保护的文章元数据索引，不返回正文。
- `compare/[slug]/route.ts`：单篇快照与 revision 轮询。
- `embed/[slug]/route.ts`：校验工作台源并签发单篇凭据。签发不请求 Notion；校对页读取文章时判定 404。旧客户端可传查询参数。

[PROTOCOL]: Update this header on change, then check AGENTS.md
