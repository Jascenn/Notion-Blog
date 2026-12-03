/*
 * [INPUT]: 依赖预览门禁、工作台 Origin 请求头与单篇凭据签发。
 * [OUTPUT]: GET 返回仅供指定工作台嵌入的短期 URL。
 * [POS]: 工作台在此取得单篇凭据；校对页读取快照时检查文章是否存在。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NextResponse } from 'next/server';
import { createPreviewEmbedToken, WORKBENCH_ORIGINS } from '@/lib/preview-embed';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const incoming = new URL(request.url);
  const parentOrigin = request.headers.get('origin') ?? incoming.searchParams.get('parentOrigin') ?? '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(slug) || !WORKBENCH_ORIGINS.includes(parentOrigin)) {
    return NextResponse.json({ error: '不支持这个工作台地址或文章标识' }, { status: 400 });
  }
  try {
    const { token, claim } = await createPreviewEmbedToken(slug, parentOrigin, process.env.PREVIEW_SECRET || '');
    const url = new URL(`/preview/compare/${slug}`, incoming.origin);
    url.searchParams.set('workbench', '1');
    url.searchParams.set('embedToken', token);
    return NextResponse.json({ path: url.pathname + url.search, expiresAt: claim.expiresAt }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    logger.error('Failed to create preview embed session', error);
    return NextResponse.json({ error: '创建校对预览失败' }, { status: 502 });
  }
}
