# components/preview/
> L2 | Parent: ../../../AGENTS.md

- `CompareWorkbench.tsx`：单页校对布局与刷新；不打开额外分屏窗口。
- `compare.module.css`：单双栏布局与常显对齐工具。窄屏支持手动双栏。
- `NotionDocumentView.tsx`：原生块仿真；属性表默认折叠，可展开查阅。
- `notion-document.module.css`：Notion 字体、空行、属性表与块样式。
- `useCompareScroll.ts`：按正文同步，支持手动起点校准和重置；排除属性区与文章推荐区。
- `PreviewEmbedBridge.tsx`：工作台内嵌适配；隐藏博客外壳并同步主题与可见状态。
- `OptimizedPages.tsx`：优化版列表、文章和关于页渲染。
- `OptimizedLanguageSwitcher.tsx`：优化版中英文路由切换。
- `OptimizedSearchClient.tsx`：公开页与优化版预览共用搜索；网址保存关键词和标签键，支持切换语言。
- `CopyContactButton.tsx`：联系信息复制与失败提示。
- `VersionCompareBar.tsx`：原版和优化版切换；嵌入校对页时隐藏。

[PROTOCOL]: Update this header on change, then check AGENTS.md
