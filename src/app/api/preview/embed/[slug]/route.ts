// Static-export placeholder: this API is served by the Cloudflare Worker
// (simple-blog-api) in production. The route file stays only because the
// migration branch was pushed without file deletions; it renders a static
// 410 body and must not gain dynamic handlers here.
export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ slug: '__placeholder__' }];
}

export function GET() {
  return new Response('gone', { status: 410 });
}
