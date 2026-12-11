/*
 * [INPUT]: 依赖版本浮条和工作台嵌入适配器。
 * [OUTPUT]: 提供不可索引的预览布局。
 * [POS]: 预览页面共用外层，嵌入时隐藏博客导航和页脚。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Metadata } from 'next';
import VersionCompareBar from '@/components/preview/VersionCompareBar';
import PreviewEmbedBridge from '@/components/preview/PreviewEmbedBridge';

export const metadata: Metadata = {
  title: '首页版本对比',
  robots: { index: false, follow: false },
};

export default function PreviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PreviewEmbedBridge />
      <VersionCompareBar />
      {children}
    </>
  );
}
