import { notFound } from 'next/navigation';
import BlogPostView from '@/components/BlogPostView';
import { getPostBySlug, getPostsOnly } from '@/lib/notion';
import { logger } from '@/lib/logger';
import { RSS_ALTERNATE_TYPES } from '@/lib/site';

// 启用增量静态再生成（ISR）- 每 60 秒重新验证一次


// 生成静态路径（可选：用于构建时的静态生成）
export const dynamicParams = false;

export async function generateStaticParams() {
  try {
    const posts = await getPostsOnly();
    if (posts.length === 0) {
      // CI builds without Notion credentials only verify compilation; emit a
      // placeholder param so static export can finish. Production builds
      // (Cloudflare Pages) always have credentials and keep the empty-site guard.
      if (process.env.CI && !process.env.NOTION_TOKEN && !process.env.NOTION_SECRET) {
        return [{ slug: '__ci_placeholder__' }];
      }
      throw new Error('No published posts from Notion; refusing to build an empty site');
    }
    return posts.map((post) => ({
      slug: post.slug,
    }));
  } catch (error) {
    logger.error('Error generating static params', error);
    throw error;
  }
}

// 生成页面元数据
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = await getPostBySlug(slug);

  // 文章不存在时在这里直接 404：若仅在页面组件中 notFound()，
  // 元数据会先正常解析导致 HTML shell 以 200 提交（软 404）
  if (!post) {
    notFound();
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://lingyi.me';

  return {
    title: post.title,
    description: post.excerpt || post.title,
    alternates: {
      ...RSS_ALTERNATE_TYPES,
      canonical: `${siteUrl}/${post.slug}`,
      languages: {
        'zh-CN': `${siteUrl}/${post.slug}`,
        'en-US': `${siteUrl}/en/${post.slug}`,
      },
    },
    openGraph: {
      type: 'article',
      title: post.title,
      description: post.excerpt || post.title,
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt || post.publishedAt,
      url: `${siteUrl}/${post.slug}`,
      images: post.cover
        ? [{ url: post.cover }]
        : [{ url: '/og-default.png', width: 1200, height: 630, alt: post.title }],
    },
    twitter: {
      card: 'summary_large_image',
      title: post.title,
      description: post.excerpt || post.title,
      images: post.cover ? [post.cover] : ['/og-default.png'],
    },
  };
}

export default async function BlogPostPage({ params }: { params: Promise<{ slug: string }> }) {
  return <BlogPostView params={params} />;
}
