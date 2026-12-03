/*
 * [INPUT]: 依赖校对快照、单篇嵌入验证与 CompareWorkbench。
 * [OUTPUT]: 渲染 /preview/compare/[slug] 页面，并声明 noindex 元数据
 * [POS]: 校对入口；验证嵌入参数并注入首屏快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import CompareWorkbench from '@/components/preview/CompareWorkbench';
import { buildPreviewSnapshot } from '@/lib/preview';
import { verifyPreviewEmbedToken } from '@/lib/preview-embed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata: Metadata = {
  title: '博客三源对照预览',
  robots: { index: false, follow: false, nocache: true },
};

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

export default async function ComparePreviewPage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const snapshot = await buildPreviewSnapshot(slug);
  if (!snapshot) notFound();

  const query = await searchParams;
  const token = typeof query.embedToken === 'string' ? query.embedToken : '';
  const claim = query.workbench === '1' && token ? await verifyPreviewEmbedToken(token, process.env.PREVIEW_SECRET || '') : null;
  return <CompareWorkbench initial={snapshot} embed={claim ? { token, parentOrigin: claim.parentOrigin, theme: query.theme === 'dark' ? 'dark' : 'light' } : undefined} />;
}
