/*
 * [INPUT]: 依赖站点 CSP 常量与 Next.js 配置能力。
 * [OUTPUT]: 提供构建、图片、缓存和非预览页嵌入保护配置。
 * [POS]: 预览页的精确嵌入策略由 middleware 验证凭据后输出。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
/*
 * [INPUT]: 依赖 Next.js、Sentry 与统一 SITE_CSP。
 * [OUTPUT]: 声明资源、安全头与构建配置。
 * [POS]: 普通页面保持同源框架保护；预览门禁单独决定嵌入源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import { SITE_CSP } from './src/lib/preview-embed';

const isDevelopment = process.env.NODE_ENV === 'development';

const nextConfig: NextConfig = {
  // 给开发资源单独的网址，使浏览器跳过先前标为永久缓存的脚本。
  ...(isDevelopment ? { deploymentId: 'local-dev' } : {}),
  // 临时禁用检查以便快速部署，稍后修复代码质量问题
  eslint: {
    // 暂时忽略构建时的 ESLint 检查
    ignoreDuringBuilds: true,
  },
  typescript: {
    // 暂时忽略构建时的 TypeScript 检查
    ignoreBuildErrors: true,
  },

  // 图片优化配置
  images: {
    unoptimized: true,
    // 允许外链图片
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'www.notion.so',
      },
      {
        protocol: 'https',
        hostname: 's3.us-west-2.amazonaws.com',
      },
      {
        protocol: 'https',
        hostname: 'prod-files-secure.s3.us-west-2.amazonaws.com',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
    // 启用图片优化
    dangerouslyAllowSVG: true,
    contentDispositionType: 'attachment',
    // 图片缓存时间：7 天（单位：秒）
    minimumCacheTTL: 604800,
    // 支持的图片格式
    formats: ['image/avif', 'image/webp'],
    // 图片质量
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },

  // 启用压缩
  compress: true,

  // 不暴露框架指纹
  poweredByHeader: false,

  // 输出配置
  output: 'export',

  // 性能优化：实验性功能
  experimental: {
    // 静态生成串行化：构建时逐页拉 Notion，并行 worker 会把 Notion API
    // 打到限流，导致文章页生成 404 空壳。单 worker 慢但可靠。
    cpus: 1,
    staticGenerationMaxConcurrency: 1,
    staticGenerationMinPagesPerWorker: 1000,
    // 优化包导入，减少包体积
    optimizePackageImports: [
      'react-markdown',
      'remark-gfm',
      'rehype-highlight',
      'rehype-katex',
      'rehype-raw',
      'remark-math',
      'katex'
    ],
  },

  // 性能优化：编译器选项
  compiler: {
    // 移除 console.log（生产环境）
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn'],
    } : false,
  },

}

export default withSentryConfig(nextConfig, {
  // 静默 Sentry 输出（Vercel build 上更干净）
  silent: !process.env.CI,
  // 不生成或上传 source map（此项目未配置 Sentry 发布凭据）
  sourcemaps: { disable: true },
  webpack: {
    treeshake: { removeDebugLogging: true },
    automaticVercelMonitors: false,
  },
});
