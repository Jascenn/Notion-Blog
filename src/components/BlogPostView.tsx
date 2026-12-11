/**
 * [INPUT]: 读取中文文章、系列顺序和评论配置。
 * [OUTPUT]: 渲染正文、标签入口和相邻文章。
 * [POS]: 中文公开文章与原版预览共用此视图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { notFound } from 'next/navigation';
import Link from 'next/link';
import MarkdownContent from '@/components/MarkdownContent';
import TableOfContents from '@/components/TableOfContents';
import RelatedPosts from '@/components/RelatedPosts';
import ReadingTime from '@/components/ReadingTime';
import ReadingStats from '@/components/ReadingStats';
import ShareButtons from '@/components/ShareButtons';
import ExportPDFAdvanced from '@/components/ExportPDFAdvanced';
import GiscusComments from '@/components/GiscusComments';
import { getConfig, getPostBySlug, getPostsOnly } from '@/lib/notion';
import { isCommentsEnabled } from '@/lib/giscus';
import { tagSearchHref } from '@/lib/blog-tags';
import { logger } from '@/lib/logger';

interface BlogPostViewProps {
  params: Promise<{ slug: string }>;
  routePrefix?: string;
  includeDrafts?: boolean;
  noCache?: boolean;
}

export default async function BlogPostView({ params, routePrefix = '', includeDrafts = false, noCache = false }: BlogPostViewProps) {
  const { slug } = await params;
  let post: Awaited<ReturnType<typeof getPostBySlug>> = null;
  let allPosts: Awaited<ReturnType<typeof getPostsOnly>> = [];
  let commentsEnabled = true;

  try {
    const [loadedPost, loadedPosts, commentsConfig] = await Promise.all([
      getPostBySlug(slug, 'zh', includeDrafts, { noCache }),
      getPostsOnly('zh', includeDrafts),
      getConfig('comments-enabled'),
    ]);
    post = loadedPost;
    allPosts = loadedPosts;
    commentsEnabled = isCommentsEnabled(commentsConfig);
  } catch (error) {
    logger.error('Error loading post', error);
  }

  if (!post) notFound();

  // 系列导航由数据算出来：同系列、按日期排序，只链已经放出的那几篇
  const seriesName = allPosts.find((item) => item.slug === post.slug)?.series || null;
  const seriesPosts = seriesName
    ? allPosts
        .filter((item) => item.series === seriesName)
        .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))
    : [];
  const seriesIndex = seriesPosts.findIndex((item) => item.slug === post.slug);
  const prevPost = seriesIndex > 0 ? seriesPosts[seriesIndex - 1] : null;
  const nextPost =
    seriesIndex >= 0 && seriesIndex < seriesPosts.length - 1 ? seriesPosts[seriesIndex + 1] : null;

  const formatDate = (dateString: string) => new Date(dateString).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    // 固定北京时间，避免部署到 UTC 服务器后日期少一天
    timeZone: 'Asia/Shanghai',
  });
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://lingyi.me';
  const postUrl = `${siteUrl}/${slug}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt || post.title,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt || post.publishedAt,
    url: postUrl,
    author: { '@type': 'Person', name: '凌一 LingYi', url: `${siteUrl}/about` },
    publisher: { '@type': 'Person', name: '凌一 LingYi' },
    mainEntityOfPage: postUrl,
    ...(post.cover ? { image: post.cover.startsWith('http') ? post.cover : `${siteUrl}${post.cover}` } : {}),
  };

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 min-h-screen">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <article className="pb-16">
        <header className="mb-8">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-4">{post.title}</h1>
          <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
            <time>{formatDate(post.publishedAt)}</time>
            <span>•</span>
            <ReadingTime content={post.content} />
            {post.tags.length > 0 && (
              <>
                <span>•</span>
                <div className="flex flex-wrap gap-2">
                  {post.tags.map((tag) => (
                    <Link
                      key={tag.name}
                      href={tagSearchHref(routePrefix, tag.name)}
                      className={`px-2 py-1 rounded text-xs transition-colors notion-tag-${tag.color}`}
                    >
                      {tag.name}
                    </Link>
                  ))}
                </div>
              </>
            )}
          </div>
        </header>

        <div id="article-content" className="mb-12">
          <MarkdownContent content={post.content} />
        </div>

        {(prevPost || nextPost) && (
          <nav className="border-t border-gray-200 dark:border-gray-700 pt-6 mt-10 flex flex-col gap-2 text-sm">
            {prevPost && (
              <Link
                href={`${routePrefix}/${prevPost.slug}`}
                className="text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 transition-colors"
              >
                上一篇：{prevPost.title}
              </Link>
            )}
            {nextPost && (
              <Link
                href={`${routePrefix}/${nextPost.slug}`}
                className="text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 transition-colors"
              >
                下一篇：{nextPost.title}
              </Link>
            )}
          </nav>
        )}

        <footer className="border-t border-gray-200 dark:border-gray-700 pt-6 mt-8">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <ReadingStats slug={slug} />
            <div className="flex items-center gap-3">
              <ShareButtons title={post.title} url={postUrl} description={post.excerpt} />
              <ExportPDFAdvanced
                title={post.title}
                date={formatDate(post.publishedAt)}
                tags={post.tags.map((tag) => tag.name)}
                filename={post.slug}
                contentId="article-content"
              />
            </div>
          </div>
        </footer>
      </article>

      <TableOfContents content={post.content} />
      <GiscusComments slug={post.slug} locale="zh" enabled={commentsEnabled} />
      <RelatedPosts currentPost={post} allPosts={allPosts} hrefPrefix={routePrefix} />

      <div className="border-t border-gray-200 dark:border-gray-700 pt-8 pb-12 mt-16">
        <Link
          href={routePrefix || '/'}
          className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 transition-colors inline-flex items-center gap-1"
        >
          ← 返回首页
        </Link>
      </div>
    </div>
  );
}
