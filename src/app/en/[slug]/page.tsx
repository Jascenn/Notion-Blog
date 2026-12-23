import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { getConfig, getPostBySlug, getPostsOnly } from '@/lib/notion';
import { isCommentsEnabled } from '@/lib/giscus';
import { localizeOptimizedPost, localizeOptimizedPosts } from '@/lib/optimized-i18n';
import { RSS_ALTERNATE_TYPES } from '@/lib/site';
import { OptimizedArticle } from '@/components/preview/OptimizedPages';



export const dynamicParams = false;

export async function generateStaticParams() {
  try {
    const posts = await getPostsOnly('en');
    if (posts.length === 0) {
      // CI builds without Notion credentials only verify compilation; emit a
      // placeholder param so static export can finish. Production builds
      // (Cloudflare Pages) always have credentials and keep the empty-site guard.
      if (process.env.CI && !process.env.NOTION_TOKEN && !process.env.NOTION_SECRET) {
        return [{ slug: '__ci_placeholder__' }];
      }
      throw new Error('No published posts from Notion; refusing to build an empty site');
    }
    return posts.map((post) => ({ slug: post.slug }));
  } catch (error) {
    throw error;
  }
}


export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPostBySlug(slug, 'en');
  if (!post) notFound();
  const localized = localizeOptimizedPost(post, 'en');
  return {
    title: localized.title,
    description: localized.excerpt,
    alternates: {
      ...RSS_ALTERNATE_TYPES,
      canonical: `/en/${slug}`,
      languages: { 'zh-CN': `/${slug}`, 'en-US': `/en/${slug}` },
    },
    openGraph: {
      type: 'article',
      title: localized.title,
      description: localized.excerpt,
      publishedTime: localized.publishedAt,
      modifiedTime: localized.updatedAt || localized.publishedAt,
      url: `/en/${slug}`,
      images: localized.cover
        ? [{ url: localized.cover }]
        : [{ url: '/og-default.png', width: 1200, height: 630, alt: localized.title }],
    },
  };
}

export default async function EnglishArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [post, allPosts, commentsConfig] = await Promise.all([
    getPostBySlug(slug, 'en'),
    getPostsOnly('en'),
    getConfig('comments-enabled'),
  ]);
  if (!post) notFound();
  return (
    <OptimizedArticle
      post={localizeOptimizedPost(post, 'en')}
      allPosts={localizeOptimizedPosts(allPosts, 'en')}
      locale="en"
      routeRoot="/en"
      commentsEnabled={isCommentsEnabled(commentsConfig)}
    />
  );
}
