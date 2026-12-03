/*
 * [INPUT]: 依赖服务端 Bearer 密钥与单篇嵌入凭据验证。
 * [OUTPUT]: 提供门禁、noindex 与限定父源的框架策略。
 * [POS]: 博客预览路由的最外层访问保护；未配置密钥时生产环境直接关闭预览
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NextRequest, NextResponse } from 'next/server';
import { embedAllowsPath, SITE_CSP, verifyPreviewEmbedToken } from './lib/preview-embed';

function safeEqual(left: string, right: string): boolean {
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function isLocalHost(host: string | null): boolean {
  if (!host) return false;
  const hostname = host.split(':')[0];
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function withPrivateHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Frame-Options', 'SAMEORIGIN');
  response.headers.set('Content-Security-Policy', `${SITE_CSP} frame-ancestors 'self';`);
  return response;
}

export async function middleware(request: NextRequest) {
  const secret = process.env.PREVIEW_SECRET || '';
  if (request.nextUrl.searchParams.has('token')) {
    return withPrivateHeaders(new NextResponse('Open this preview from the workbench.', { status: 401 }));
  }
  const authorization = request.headers.get('authorization') || '';
  const embedToken = request.nextUrl.searchParams.get('embedToken') || (/^PreviewEmbed\s+/i.test(authorization) ? authorization.replace(/^PreviewEmbed\s+/i, '') : '');
  if (embedToken) {
    const claim = await verifyPreviewEmbedToken(embedToken, secret);
    if (!claim || !embedAllowsPath(request.nextUrl.pathname, claim)) {
      return withPrivateHeaders(new NextResponse('Preview embed session expired or invalid.', { status: 401 }));
    }
    const response = withPrivateHeaders(NextResponse.next());
    response.headers.delete('X-Frame-Options');
    response.headers.set('Content-Security-Policy', `${SITE_CSP} frame-ancestors 'self' ${claim.parentOrigin};`);
    return response;
  }

  if (!secret) {
    if (process.env.NODE_ENV !== 'production' && isLocalHost(request.headers.get('host'))) {
      return withPrivateHeaders(NextResponse.next());
    }
    return withPrivateHeaders(
      new NextResponse('Preview is disabled: PREVIEW_SECRET is not configured.', { status: 503 }),
    );
  }

  const bearer = /^Bearer (\S+)$/i.exec(authorization)?.[1] || '';
  if (!safeEqual(bearer, secret)) {
    return withPrivateHeaders(new NextResponse('Preview access denied.', { status: 401 }));
  }
  return withPrivateHeaders(NextResponse.next());
}

export const config = {
  matcher: ['/preview/:path*', '/api/preview/:path*'],
};
