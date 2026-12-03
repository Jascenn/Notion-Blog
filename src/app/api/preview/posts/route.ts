/*
 * [INPUT]: 依赖 lib/preview 的 getPreviewIndex 与 lib/logger
 * [OUTPUT]: GET 返回 { ok, generatedAt, count, items }，items 只含 slug、标题、状态、时间与链接
 * [POS]: /api/preview 的列表端点；工作台据此渲染文章清单，正文不经过这里
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NextResponse } from 'next/server';
import { getPreviewIndex } from '@/lib/preview';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const items = await getPreviewIndex();
    return NextResponse.json(
      { ok: true, generatedAt: new Date().toISOString(), count: items.length, items },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    logger.error('Failed to load preview post index', error);
    return NextResponse.json({ ok: false, error: '读取博客文章列表失败' }, { status: 502 });
  }
}
