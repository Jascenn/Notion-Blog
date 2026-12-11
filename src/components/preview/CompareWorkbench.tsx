'use client';

/*
 * [INPUT]: 依赖原生块快照、内置滚动 Hook 与可选嵌入凭据。
 * [OUTPUT]: 导出单页三源校对，提供自适应单双栏、常显对齐控件与轮询刷新。
 * [POS]: 左栏仿真，博客两栏走真实路由；嵌入时向工作台报告过期。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import MarkdownContent from '@/components/MarkdownContent';
import NotionDocumentView from './NotionDocumentView';
import { useCompareScroll } from './useCompareScroll';
import type {
  PreviewCompareSnapshot,
  PreviewPostSnapshot,
  PreviewPostStatus,
} from '@/lib/preview';
import styles from './compare.module.css';

type PaneId = 'notion' | 'zh' | 'en';
type PairId = 'notion-zh' | 'zh-en' | 'notion-en';

const PAIRS: Record<PairId, [PaneId, PaneId]> = {
  'notion-zh': ['notion', 'zh'],
  'zh-en': ['zh', 'en'],
  'notion-en': ['notion', 'en'],
};

const PAIR_LABELS: Record<PairId, string> = {
  'notion-zh': 'Notion 预览 ↔ 博客中文',
  'zh-en': '博客中文 ↔ 博客英文',
  'notion-en': 'Notion 预览 ↔ 博客英文',
};

const PANE_LABELS: Record<PaneId, { title: string; kicker: string }> = {
  notion: { title: 'Notion 仿真预览', kicker: 'NOTION · ORIGINAL BLOCKS' },
  zh: { title: '博客中文', kicker: 'BLOG · ZH' },
  en: { title: '博客英文', kicker: 'BLOG · EN' },
};

function formatClock(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function statusLabel(status?: PreviewPostStatus | null): string {
  if (status === 'published') return '已发布';
  if (status === 'scheduled') return '已排期';
  if (status === 'draft') return '草稿';
  return '—';
}

function charCount(content: string): number {
  return content.replace(/\s/g, '').length;
}

type SyncTone = 'synced' | 'checking' | 'updated' | 'error';

interface SyncState {
  tone: SyncTone;
  text: string;
  at: string;
}

interface CompareWorkbenchProps {
  initial: PreviewCompareSnapshot;
  embed?: { token: string; parentOrigin: string; theme: 'dark' | 'light' };
}

export default function CompareWorkbench({ initial, embed }: CompareWorkbenchProps) {
  const [snapshot, setSnapshot] = useState(initial);
  const [view, setView] = useState<'dual' | 'single'>('single');
  const [pair, setPair] = useState<PairId>('notion-zh');
  const [activeTab, setActiveTab] = useState<PaneId>('notion');
  const [notionMode, setNotionMode] = useState<'original' | 'preview' | 'source'>('original');
  const [scrollLinked, setScrollLinked] = useState(true);
  const [adjustingScroll, setAdjustingScroll] = useState(false);
  const [loadedFrames, setLoadedFrames] = useState<Record<string, boolean>>({});
  const [sync, setSync] = useState<SyncState>({
    tone: 'synced',
    text: '已同步',
    at: formatClock(initial.checkedAt),
  });
  const revisionRef = useRef(initial.revision);
  const busyRef = useRef(false);
  const frameRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const rootRef = useRef<HTMLDivElement | null>(null);
  const slug = initial.slug;
  const scrollAlignment = useCompareScroll(rootRef, scrollLinked && view === 'dual', `${snapshot.revision}:${pair}:${notionMode}`);

  const runCheck = useCallback(async (force = false) => {
    if (busyRef.current) return;
    if (embed && document.documentElement.dataset.workbenchActive === 'false') return;
    busyRef.current = true;
    if (force) {
      setSync({ tone: 'checking', text: '正在重新读取 Notion…', at: formatClock(new Date()) });
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const params = new URLSearchParams();
      if (force) params.set('force', '1');
      else params.set('since', revisionRef.current);
      const response = await fetch(`/api/preview/compare/${encodeURIComponent(slug)}?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
        headers: embed ? { Authorization: `PreviewEmbed ${embed.token}` } : undefined,
      });
      if (response.status === 401 && embed) window.parent.postMessage({ type: 'wb-blog-expired', slug }, embed.parentOrigin);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);

      if (data.changed && data.snapshot) {
        setSnapshot(data.snapshot);
        revisionRef.current = data.snapshot.revision;
        setSync({
          tone: 'updated',
          text: '检测到更新，已重新渲染',
          at: formatClock(new Date()),
        });
        return;
      }

      setSync({
        tone: 'synced',
        text: force ? '已同步 · 无变化' : '已同步',
        at: formatClock(data.checkedAt || new Date()),
      });
    } catch (error) {
      const reason = error instanceof DOMException && error.name === 'AbortError'
        ? '同步超时'
        : error instanceof Error
          ? error.message
          : '未知错误';
      setSync({
        tone: 'error',
        text: `同步失败 · 保留上次内容（${reason}）`,
        at: formatClock(new Date()),
      });
    } finally {
      window.clearTimeout(timeout);
      busyRef.current = false;
    }
  }, [slug, embed]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void runCheck(false);
    }, 8000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void runCheck(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [runCheck]);

  // 以内嵌窗口的可用宽度选择初始布局，用户可随时手动切换。
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 720px)');
    const fitWidth = () => {
      setView(wide.matches ? 'dual' : 'single');
      setAdjustingScroll(false);
    };
    const pane = new URLSearchParams(window.location.search).get('pane');
    if (pane === 'zh' || pane === 'en' || pane === 'notion') {
      setActiveTab(pane);
      setView('single');
    } else {
      fitWidth();
    }
    wide.addEventListener('change', fitWidth);
    return () => wide.removeEventListener('change', fitWidth);
  }, []);

  // 单屏模式下「双栏组合」决定当前显示哪一栏。
  // 切换组合一律回到该组合的左栏，避免单屏停留在上一组合的旧内容。
  // 首次挂载不执行，否则会覆盖 ?pane=zh 指定的栏位。
  const pairTouched = useRef(false);
  useEffect(() => {
    if (!pairTouched.current) {
      pairTouched.current = true;
      return;
    }
    setActiveTab(PAIRS[pair][0]);
  }, [pair]);

  // 真实渲染路由要现场读 Notion，首屏通常要几秒；换 revision 时重新显示加载态。
  useEffect(() => {
    setLoadedFrames({});
  }, [snapshot.revision]);

  // iframe 可能在 React 水合前就完成加载，onLoad 事件会丢失。
  // 这里在挂载后主动探测一次文档状态，并用短轮询兜底，避免遮罩永久停留。
  useEffect(() => {
    const check = () => {
      let settled = true;
      for (const [id, frame] of Object.entries(frameRefs.current)) {
        if (!frame) continue;
        const doc = frame.contentDocument;
        if (doc && doc.readyState === 'complete' && doc.querySelector('article .prose')) {
          setLoadedFrames((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
        } else {
          settled = false;
        }
      }
      return settled;
    };
    if (check()) return;
    const timer = window.setInterval(() => {
      if (check()) window.clearInterval(timer);
    }, 600);
    const stop = window.setTimeout(() => window.clearInterval(timer), 30000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [snapshot.revision, pair, view, activeTab]);

  const title = snapshot.zh?.title || snapshot.en?.title || snapshot.slug;
  const pairPanes = PAIRS[pair];

  const hasBothPanes = pairPanes.every(id => id === 'notion' ? snapshot.source : snapshot[id]);
  const panesReady = view === 'dual' && hasBothPanes && pairPanes.every(id => id === 'notion' || loadedFrames[id]);
  const alignmentHint = view === 'single' ? '切换到双栏即可对齐' : !hasBothPanes ? '两栏都有正文时可以对齐' : !panesReady ? '正在加载正文…' : '';

  const paneContent = (id: PaneId): PreviewPostSnapshot | null => {
    if (id === 'notion') return snapshot.source;
    return snapshot[id];
  };

  // 博客侧直接嵌真实渲染路由，样式与线上一致；revision 变化时地址随之变化，
  // iframe 会自动重载，避免引用旧缓存。
  const frameSrc = (id: 'zh' | 'en'): string => {
    const base = id === 'zh'
      ? `/preview/original/${encodeURIComponent(slug)}?drafts=1&embed=1`
      : `/preview/optimized/en/${encodeURIComponent(slug)}?embed=1`;
    const extra = embed ? `&workbench=1&embedToken=${encodeURIComponent(embed.token)}&theme=${embed.theme}` : '';
    return `${base}&v=${encodeURIComponent(snapshot.revision)}${extra}`;
  };

  const renderPane = (id: PaneId) => {
    const post = paneContent(id);
    const isNotion = id === 'notion';
    const isEnglish = id === 'en';
    const paneTitle = isNotion ? 'Notion 仿真预览' : isEnglish ? '博客英文' : '博客中文';
    const badge = post
      ? isNotion
        ? '已读取'
        : statusLabel(post.status)
      : isEnglish
        ? '尚未创建'
        : '缺失';
    const badgeTone = post ? (isNotion ? 'neutral' : post.status) : 'missing';

    return (
      <section
        key={id}
        className={styles.pane}
        data-pane={id}
        data-active={activeTab === id}
        data-in-pair={pairPanes.includes(id)}
        data-frame={isNotion ? undefined : 'true'}
        aria-label={paneTitle}
      >
        <header className={styles.paneHead}>
          <div className={styles.paneTitleBlock}>
            <span className={styles.paneKicker}>{PANE_LABELS[id].kicker}</span>
            <h2>{paneTitle}</h2>
          </div>
          <span className={styles.badge} data-tone={badgeTone}>{badge}</span>
        </header>

        {isNotion && post ? (
          <div className={styles.paneTools}>
            <div className={styles.miniSeg} role="group" aria-label="Notion 显示方式">
              <button type="button" className={notionMode === 'original' ? styles.miniOn : ''} aria-pressed={notionMode === 'original'} onClick={() => setNotionMode('original')}>
                Notion 版式
              </button>
              <button
                type="button"
                className={notionMode === 'preview' ? styles.miniOn : ''}
                aria-pressed={notionMode === 'preview'}
                onClick={() => setNotionMode('preview')}
              >
                转换预览
              </button>
              <button
                type="button"
                className={notionMode === 'source' ? styles.miniOn : ''}
                aria-pressed={notionMode === 'source'}
                onClick={() => setNotionMode('source')}
              >
                Markdown 源码
              </button>
            </div>
          </div>
        ) : null}

        {post && isNotion && notionMode === 'original' ? (
          <div className={styles.notionBody} data-scroll-body>
            {snapshot.sourceDocument ? <NotionDocumentView document={snapshot.sourceDocument} /> : <p className={styles.empty}>Notion 内容暂不可用，请立即刷新。</p>}
          </div>
        ) : post && isNotion ? (
          <>
            <div className={styles.paneMeta}>
              <span>最近编辑 {formatDateTime(post.updatedAt)}</span>
              <span>Published {formatDate(post.publishedAt)}</span>
              <span>{charCount(post.content).toLocaleString()} 字</span>
            </div>
            <div className={styles.paneBody} data-scroll-body>
              <p className={styles.sourceNotice}>这是 Markdown 转换稿，排版与 Notion 原页不同。</p>
              <h1 className={styles.articleTitle}>{post.title}</h1>
              {notionMode === 'source' ? (
                <pre className={styles.source}>{post.content}</pre>
              ) : (
                <MarkdownContent content={post.content} />
              )}
            </div>
          </>
        ) : post ? (
          <>
            <div className={styles.paneMeta}>
              <span>最近编辑 {formatDateTime(post.updatedAt)}</span>
              <span>Published {formatDate(post.publishedAt)}</span>
              <span>真实页面 · {scrollLinked && view === 'dual' ? '同步滚动' : '独立滚动'}</span>
            </div>
            <div className={styles.paneFrameWrap}>
              {loadedFrames[id] ? null : (
                <div className={styles.frameLoading}>正在加载真实页面…</div>
              )}
              <iframe
                ref={(node) => {
                  frameRefs.current[id] = node;
                }}
                className={styles.paneFrame}
                src={frameSrc(id === 'en' ? 'en' : 'zh')}
                title={`${paneTitle}真实渲染`}
                onLoad={event => {
                  const ready = Boolean(event.currentTarget.contentDocument?.querySelector('article .prose'));
                  setLoadedFrames(prev => ({ ...prev, [id]: ready }));
                }}
              />
            </div>
          </>
        ) : (
          <div className={styles.empty}>
            <p className={styles.emptyTitle}>{isEnglish ? '英文版本尚未创建' : `${paneTitle}缺失`}</p>
            <p>
              {isEnglish
                ? '这里不会回退显示中文或旧译文。Notion 中新建 En-US 记录后，本页会在下次轮询时自动出现。'
                : 'Notion 中没有找到中文记录。请检查 Slug 与 Language 字段。'}
            </p>
            {snapshot.notionUrl ? (
              <a href={snapshot.notionUrl} target="_blank" rel="noopener noreferrer">打开 Notion</a>
            ) : null}
          </div>
        )}
      </section>
    );
  };

  return (
    <div ref={rootRef} className={styles.shell} data-view={view} data-pair={pair} data-embedded={Boolean(embed)}>
      <div className={styles.topbar}>
        <Link href="/preview/optimized" className={styles.backLink}>← 返回整站预览</Link>
        <span className={styles.privateTag}>仅校对使用 · noindex, nofollow</span>
      </div>

      <header className={styles.header}>
        <div className={styles.heading}>
          <p className={styles.kicker}>NOTION → BLOG · 三源对照</p>
          <h1>{title}</h1>
          <p className={styles.slug}>{snapshot.slug}</p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primaryAction}
            onClick={() => void runCheck(true)}
            disabled={sync.tone === 'checking'}
          >
            立即刷新
          </button>
          {snapshot.notionUrl ? (
            <a href={snapshot.notionUrl} target="_blank" rel="noopener noreferrer">Notion 编辑</a>
          ) : null}
          {snapshot.notionPublicUrl ? (
            <a href={snapshot.notionPublicUrl} target="_blank" rel="noopener noreferrer">Notion 真身</a>
          ) : null}
          <a href={snapshot.onlineUrlZh} target="_blank" rel="noopener noreferrer">线上中文</a>
          {snapshot.en ? (
            <a href={snapshot.onlineUrlEn} target="_blank" rel="noopener noreferrer">线上英文</a>
          ) : null}
        </div>
      </header>

      <div className={styles.scrollTools}>
        <button type="button" role="switch" disabled={!panesReady} aria-checked={view === 'dual' && scrollLinked} onClick={() => { setAdjustingScroll(false); setScrollLinked(value => !value); }}>
          {view === 'dual' && scrollLinked ? '同步滚动：开' : '同步滚动：关'}
        </button>
        <div className={styles.alignmentTools}>
          <button type="button" disabled={!panesReady} onClick={() => {
            scrollAlignment.alignBody();
            setAdjustingScroll(false);
            setScrollLinked(true);
          }}>正文对齐</button>
          <button type="button" disabled={!panesReady} onClick={() => {
            if (adjustingScroll) {
              if (scrollAlignment.calibrate()) { setScrollLinked(true); setAdjustingScroll(false); }
            } else { setScrollLinked(false); setAdjustingScroll(true); }
          }}>{adjustingScroll ? '从当前位置同步' : '调整对齐'}</button>
          {scrollAlignment.calibrated ? <button type="button" disabled={!panesReady} onClick={() => {
            scrollAlignment.resetAlignment();
            setAdjustingScroll(false);
          }}>重置对齐</button> : null}
        </div>
        <span role="status">{alignmentHint || (adjustingScroll ? '分别滚到想比较的位置，再点「从当前位置同步」' : scrollAlignment.calibrated ? '已使用自定义起点同步' : '按正文进度同步，Notion 属性区不计入')}</span>
      </div>

      <div className={styles.statusGrid} aria-label="内容状态">
        <div className={styles.statusCell}>
          <span>NOTION 原生内容</span>
          <b>{snapshot.source ? '已读取' : '缺失'}</b>
          <small>
            {snapshot.notionPublicUrl ? '已发布到 web' : '未发布到 web'} · 最近编辑 {formatDateTime(snapshot.source?.updatedAt)}
          </small>
        </div>
        <div className={styles.statusCell}>
          <span>博客中文</span>
          <b>{snapshot.zh ? statusLabel(snapshot.zh.status) : '缺失'}</b>
          <small>Published Date {formatDate(snapshot.zh?.publishedAt)}</small>
        </div>
        <div className={styles.statusCell}>
          <span>博客英文</span>
          <b>{snapshot.en ? statusLabel(snapshot.en.status) : '英文版本尚未创建'}</b>
          <small>{snapshot.en ? `Published Date ${formatDate(snapshot.en.publishedAt)}` : '不回退旧译文'}</small>
        </div>
        <div className={styles.statusCell} data-tone={sync.tone}>
          <span>同步状态</span>
          <b>{sync.text}</b>
          <small>最近检查 {sync.at}</small>
        </div>
      </div>

      <div className={styles.toolbar}>
        <div className={styles.seg} role="group" aria-label="页面布局">
          <button
            type="button"
            className={view === 'dual' ? styles.on : ''}
            aria-pressed={view === 'dual'}
            onClick={() => setView('dual')}
          >
            双栏
          </button>
          <button
            type="button"
            className={view === 'single' ? styles.on : ''}
            aria-pressed={view === 'single'}
            onClick={() => { setAdjustingScroll(false); setView('single'); }}
          >
            单屏
          </button>
        </div>
        <div className={styles.pairGroup} role="group" aria-label="双栏对照组合">
          {(Object.keys(PAIR_LABELS) as PairId[]).map((key) => (
            <button
              key={key}
              type="button"
              className={pair === key ? styles.pairOn : ''}
              aria-pressed={pair === key}
              onClick={() => setPair(key)}
            >
              {PAIR_LABELS[key]}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="切换内容来源">
        {(['notion', 'zh', 'en'] as PaneId[]).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={activeTab === id ? styles.tabOn : ''}
            onClick={() => setActiveTab(id)}
          >
            {PANE_LABELS[id].title}
          </button>
        ))}
      </div>

      <div className={styles.grid}>
        {renderPane('notion')}
        {renderPane('zh')}
        {renderPane('en')}
      </div>
    </div>
  );
}
