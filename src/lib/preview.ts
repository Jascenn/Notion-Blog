/*
 * [INPUT]: 依赖 lib/notion 的文章读取与 notion-document 的原生块读取
 * [OUTPUT]: 导出三源校对快照、文章索引与 revision 计算
 * [POS]: 博客预览层的聚合模块；页面与 /api/preview 共用同一份快照口径
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  getPostBySlug,
  getPreviewMetasBySlug,
  getPreviewPostMetas,
  isReleased,
  type NotionLocale,
  type NotionPost,
  type NotionPreviewMeta,
} from './notion';
import { getNotionDocument, type NotionDocument } from './notion-document';

export type PreviewPostStatus = 'published' | 'scheduled' | 'draft';

export interface PreviewPostSnapshot {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  published: boolean;
  status: PreviewPostStatus;
  publishedAt: string;
  updatedAt: string;
  language: NotionLocale;
}

export interface PreviewCompareSnapshot {
  slug: string;
  revision: string;
  checkedAt: string;
  notionUrl: string;
  notionPublicUrl: string;
  onlineUrlZh: string;
  onlineUrlEn: string;
  source: PreviewPostSnapshot | null;
  sourceDocument: NotionDocument | null;
  zh: PreviewPostSnapshot | null;
  en: PreviewPostSnapshot | null;
}

export interface PreviewIndexItem {
  slug: string;
  title: string;
  titleZh: string;
  titleEn: string;
  published: boolean;
  status: PreviewPostStatus;
  publishedAt: string;
  updatedAt: string;
  hasEnglish: boolean;
  englishStatus: PreviewPostStatus | null;
  notionUrl: string;
  notionPublicUrl: string;
  onlineUrl: string;
  onlineUrlEn: string;
}

function statusOf(meta: NotionPreviewMeta): PreviewPostStatus {
  if (!meta.published) return 'draft';
  return isReleased({ publishedAt: meta.publishedAt }) ? 'published' : 'scheduled';
}

function toSnapshot(post: NotionPost, meta: NotionPreviewMeta): PreviewPostSnapshot {
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    content: post.content,
    published: meta.published,
    status: statusOf(meta),
    publishedAt: meta.publishedAt,
    updatedAt: meta.updatedAt,
    language: meta.language,
  };
}

function siteBase(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'https://lingyi.me').replace(/\/$/, '');
}

export function previewRevision(metas: NotionPreviewMeta[]): string {
  return metas
    .slice()
    .sort((a, b) => a.language.localeCompare(b.language))
    .map((meta) => `${meta.id}:${meta.updatedAt}`)
    .join('|');
}

export async function buildPreviewSnapshot(slug: string): Promise<PreviewCompareSnapshot | null> {
  const metas = await getPreviewMetasBySlug(slug);
  if (metas.length === 0) return null;

  const zhMeta = metas.find((meta) => meta.language === 'zh') || null;
  const enMeta = metas.find((meta) => meta.language === 'en') || null;
  const sourceMeta = zhMeta || enMeta;
  const [zhPost, enPost, sourceDocument] = await Promise.all([
    zhMeta ? getPostBySlug(slug, 'zh', true, { noCache: true }) : Promise.resolve(null),
    enMeta ? getPostBySlug(slug, 'en', true, { noCache: true }) : Promise.resolve(null),
    sourceMeta ? getNotionDocument(sourceMeta.id) : Promise.resolve(null),
  ]);

  const zh = zhPost && zhMeta ? toSnapshot(zhPost, zhMeta) : null;
  const en = enPost && enMeta ? toSnapshot(enPost, enMeta) : null;
  const source = zh || en;
  const base = siteBase();

  return {
    slug,
    revision: previewRevision(metas),
    checkedAt: new Date().toISOString(),
    notionUrl: source?.id ? `https://www.notion.so/${source.id.replace(/-/g, '')}` : '',
    notionPublicUrl: zhMeta?.publicUrl || enMeta?.publicUrl || '',
    onlineUrlZh: `${base}/${slug}`,
    onlineUrlEn: `${base}/en/${slug}`,
    source,
    sourceDocument,
    zh,
    en,
  };
}

export async function getPreviewIndex(): Promise<PreviewIndexItem[]> {
  const metas = await getPreviewPostMetas();
  const grouped = new Map<string, { zh: NotionPreviewMeta | null; en: NotionPreviewMeta | null }>();

  for (const meta of metas) {
    const entry = grouped.get(meta.slug) || { zh: null, en: null };
    if (meta.language === 'en') entry.en = meta;
    else entry.zh = meta;
    grouped.set(meta.slug, entry);
  }

  const base = siteBase();
  return [...grouped.entries()]
    .map(([slug, entry]) => {
      const primary = entry.zh || entry.en;
      if (!primary) return null;
      return {
        slug,
        title: primary.title,
        titleZh: entry.zh?.title || '',
        titleEn: entry.en?.title || '',
        published: primary.published,
        status: statusOf(primary),
        publishedAt: primary.publishedAt,
        updatedAt: primary.updatedAt,
        hasEnglish: Boolean(entry.en),
        englishStatus: entry.en ? statusOf(entry.en) : null,
        notionUrl: primary.pageUrl,
        notionPublicUrl: primary.publicUrl,
        onlineUrl: `${base}/${slug}`,
        onlineUrlEn: `${base}/en/${slug}`,
      } satisfies PreviewIndexItem;
    })
    .filter((item): item is PreviewIndexItem => Boolean(item))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
