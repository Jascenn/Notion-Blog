'use client';

/*
 * [INPUT]: 依赖受限嵌入凭据中的父源与工作台消息。
 * [OUTPUT]: 隐藏博客外壳，同步主题和可见状态。
 * [POS]: 预览布局的嵌入适配器；不向父页面发送正文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useEffect } from 'react';

export default function PreviewEmbedBridge() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('embedToken');
    if (params.get('workbench') !== '1' || !token) return;
    let claim: { slug: string; parentOrigin: string; expiresAt: number };
    try { claim = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))); }
    catch { return; }
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.dataset.workbenchPreview = 'true';
    root.dataset.workbenchActive = 'true';
    let theme = params.get('theme') === 'dark' ? 'dark' : 'light';
    const applyTheme = (value: string) => {
      theme = value === 'dark' ? 'dark' : 'light';
      root.classList.toggle('dark', theme === 'dark');
      root.style.colorScheme = theme;
      document.querySelectorAll('iframe').forEach(frame => frame.contentWindow?.postMessage({ type: 'wb-blog-theme', theme }, window.location.origin));
    };
    const receive = (event: MessageEvent) => {
      if (event.source === window.parent && [claim.parentOrigin, window.location.origin].includes(event.origin)) {
        if (event.data?.type === 'wb-blog-theme') applyTheme(event.data.theme);
        if (event.data?.type === 'wb-blog-active') root.dataset.workbenchActive = event.data.active ? 'true' : 'false';
      }
      if (event.origin === window.location.origin && event.data?.type === 'wb-blog-theme-request') {
        const child = Array.from(document.querySelectorAll('iframe')).find(frame => frame.contentWindow === event.source);
        child?.contentWindow?.postMessage({ type: 'wb-blog-theme', theme }, event.origin);
      }
    };
    window.addEventListener('message', receive);
    applyTheme(theme);
    const isCompare = window.location.pathname.startsWith('/preview/compare/');
    window.parent.postMessage(isCompare
      ? { type: 'wb-blog-ready', slug: claim.slug, expiresAt: claim.expiresAt }
      : { type: 'wb-blog-theme-request' }, isCompare ? claim.parentOrigin : window.location.origin);
    return () => {
      window.removeEventListener('message', receive);
      delete root.dataset.workbenchPreview;
      delete root.dataset.workbenchActive;
      root.classList.toggle('dark', wasDark);
      root.style.colorScheme = '';
    };
  }, []);

  return <style>{`html[data-workbench-preview="true"] body > nav,
    html[data-workbench-preview="true"] body > footer {display:none!important}
    html[data-workbench-preview="true"] body > main {min-height:0!important}
    html[data-workbench-preview="true"] body {background:transparent}`}</style>;
}
