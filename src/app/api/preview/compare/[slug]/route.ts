/*
 * [INPUT]: 依赖 lib/preview 的 buildPreviewSnapshot / previewRevision 与 lib/notion 的 getPreviewMetasBySlug
 * [OUTPUT]: GET 返回完整校对快照；带 since 且未变化时只返回 changed:false 与 revision
 * [POS]: 轮询端点；用元数据 revision 判定变化，未变化不重读 Notion 正文
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NextResponse } from 'next/server';
import { buildPreviewSnapshot, previewRevision } from '@/lib/preview';
import { getPreviewMetasBySlug } from '@/lib/notion';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) {
    return NextResponse.json({ ok: false, error: 'slug 格式不正确' }, { status: 400 });
  }

  try {
    const url = new URL(request.url);
    const since = url.searchParams.get('since') || '';
    const force = url.searchParams.get('force') === '1';
    const metas = await getPreviewMetasBySlug(slug);
    if (metas.length === 0) {
      return NextResponse.json({ ok: false, error: '文章不存在' }, { status: 404 });
    }

    const revision = previewRevision(metas);
    const checkedAt = new Date().toISOString();
    if (!force && since && since === revision) {
      return NextResponse.json(
        { ok: true, changed: false, revision, checkedAt },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const snapshot = await buildPreviewSnapshot(slug);
    if (!snapshot) {
      return NextResponse.json({ ok: false, error: '文章不存在' }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, changed: true, snapshot },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    logger.error(`Failed to load compare snapshot for ${slug}`, error);
    return NextResponse.json({ ok: false, error: '同步 Notion 内容失败' }, { status: 502 });
  }
}
