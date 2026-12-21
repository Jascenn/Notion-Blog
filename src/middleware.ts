// No-op on the static site: middleware does not run on Cloudflare Pages
// static hosting. The preview gate it enforced on Vercel is enforced by the
// Cloudflare Worker (PREVIEW_SECRET) for /preview and /api/preview.
export function middleware() {}

export const config = {
  matcher: '/__never_match__',
};
