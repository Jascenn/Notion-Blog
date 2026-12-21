// Static-export placeholder: the preview workbench is served behind the
// PREVIEW_SECRET gate by the Cloudflare Worker, never baked into the public
// static site. No params are generated, so no preview page is emitted.
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ slug: '__placeholder__' }];
}

export default function Page() {
  return null;
}
