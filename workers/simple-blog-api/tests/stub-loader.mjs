// 测试专用模块拦截器：仅对未修改的大体积 preview/newsletter 视图模块返回轻量桩，
// 保证 src/index.js 与 src/scheduler.js 以 100% 真实源码运行测试。
export async function resolve(specifier, context, nextResolve) {
  if (
    specifier === './preview.js' ||
    specifier === './preview-pages.js' ||
    specifier === './newsletter.js'
  ) {
    return {
      url: `stub://${specifier.slice(2)}`,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === 'stub://preview.js') {
    return {
      format: 'module',
      source: 'export async function handlePreviewRequest() { return new Response("stub-preview", { status: 200 }); }',
      shortCircuit: true,
    };
  }
  if (url === 'stub://preview-pages.js') {
    return {
      format: 'module',
      source: 'export function isPreviewPagePath(p) { return p === "/preview" || p.startsWith("/preview/"); } export async function handlePreviewPage() { return new Response("stub-preview-page", { status: 200 }); }',
      shortCircuit: true,
    };
  }
  if (url === 'stub://newsletter.js') {
    return {
      format: 'module',
      source: 'export function renderConfirmEmail() { return { html: "", text: "" }; } export function renderWelcomeEmail() { return { html: "", text: "" }; } export async function sendTransactionalEmail() {} export function siteOrigin() { return "https://lingyi.me"; } export async function recordDeliveryEvent() {} export async function hasBeenSent() { return false; } export async function recordSent() {} export function renderDigestEmail() { return { html: "", text: "" }; } export async function sendDigestToRecipients() {}',
      shortCircuit: true,
    };
  }
  return nextLoad(url, context);
}
