/**
 * [INPUT]: 读取页面上的链接、本站域名和文章正文容器。
 * [OUTPUT]: 设置外链打开方式，仅在正文外追加外链图标。
 * [POS]: 根布局挂载此组件，中英文文章共用此规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
'use client';

import { useEffect, useState } from 'react';

// 本站域名：预览环境（localhost / 127.0.0.1）下也要把站内绝对链接当成内链，
// 否则本地会多出一个 ↗，和线上展示不一致。
// daily.lingyi.tools 是自有站点，导航入口不带外链箭头（2026-12-24 用户点名不要箭头）。
const SITE_HOSTS = new Set(['lingyi.me', 'www.lingyi.me', 'daily.lingyi.tools']);

// tw93 风格的外链检测和图标显示
export default function ExternalLinkIcon() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);

    // 为所有外链添加新窗口打开和图标
    const handleExternalLinks = () => {
      const links = document.querySelectorAll('a[href^="http"], a[href^="https"]');

      links.forEach((link) => {
        const anchor = link as HTMLAnchorElement;
        const currentDomain = window.location.hostname;
        const linkDomain = new URL(anchor.href).hostname;
        const isInternal = linkDomain === currentDomain || SITE_HOSTS.has(linkDomain);

        // 检查是否为外链
        if (!isInternal) {
          // 添加新窗口打开属性
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';

          // 正文只显示链接文字，避免箭头与句末标点一起换行。
          if (!anchor.closest('#article-content') && !anchor.querySelector('.external-link-icon')) {
            const icon = document.createElement('span');
            icon.className = 'external-link-icon inline-block ml-1 opacity-60';
            icon.innerHTML = '↗';
            icon.style.fontSize = '0.8em';
            anchor.appendChild(icon);
          }
        }
      });
    };

    // 初始处理
    handleExternalLinks();

    // 监听DOM变化，处理动态添加的链接
    const observer = new MutationObserver(handleExternalLinks);
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    return () => {
      observer.disconnect();
    };
  }, []);

  // 服务器端不渲染任何内容
  if (!mounted) {
    return null;
  }

  return null; // 这个组件只处理副作用，不渲染内容
}
