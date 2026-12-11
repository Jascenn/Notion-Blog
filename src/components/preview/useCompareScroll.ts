'use client';

/*
 * [INPUT]: 依赖校对根节点、同源 iframe 与同步开关。
 * [OUTPUT]: 提供正文同步、起点校准和重置，按实际双栏布局避开属性区与隐藏栏位。
 * [POS]: 校对页原生滚动逻辑；不依赖浏览器扩展。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

interface ScrollPane {
  id: string;
  element: Element;
  content: Element | null;
}

function visiblePanes(root: HTMLDivElement | null): ScrollPane[] {
  if (!root || root.dataset.view !== 'dual') return [];
  return Array.from(root.querySelectorAll<HTMLElement>('[data-pane]')).filter(pane => pane.getClientRects().length).flatMap(pane => {
    try {
      const frame = pane.querySelector('iframe');
      const element = frame ? frame.contentDocument?.scrollingElement : pane.querySelector('[data-scroll-body]');
      const content = frame ? frame.contentDocument?.querySelector('article .prose, .prose') : element?.querySelector('[data-notion-blocks], .prose, pre');
      if (frame && !content) return [];
      return element ? [{ id: pane.dataset.pane || '', element, content: content || null }] : [];
    } catch { return []; }
  });
}

function contentMetrics(pane: ScrollPane) {
  const { element, content } = pane;
  const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
  if (!content) return { start: 0, end: maximum, maximum };
  const isDocument = element === element.ownerDocument.scrollingElement;
  const viewportTop = isDocument ? 0 : element.getBoundingClientRect().top + element.clientTop;
  const contentStart = content.getBoundingClientRect().top - viewportTop + element.scrollTop;
  const navigation = isDocument ? element.ownerDocument.querySelector('body > nav') : null;
  const position = navigation ? element.ownerDocument.defaultView?.getComputedStyle(navigation).position : '';
  const obstruction = navigation && (position === 'sticky' || position === 'fixed') ? Math.max(0, navigation.getBoundingClientRect().bottom) : 0;
  const start = contentStart - obstruction;
  const end = Math.max(start, contentStart + content.getBoundingClientRect().height - element.clientHeight);
  return { start, end: Math.min(maximum, end), maximum };
}

export function useCompareScroll(rootRef: RefObject<HTMLDivElement | null>, enabled: boolean, resetKey: string) {
  const anchors = useRef<Record<string, number>>({});
  const [calibratedKey, setCalibratedKey] = useState<string | null>(null);
  const [alignmentVersion, setAlignmentVersion] = useState(0);
  const calibrate = useCallback(() => {
    const panes = visiblePanes(rootRef.current);
    if (panes.length < 2) return false;
    anchors.current = Object.fromEntries(panes.map(pane => [pane.id, pane.element.scrollTop - contentMetrics(pane).start]));
    setCalibratedKey(resetKey);
    setAlignmentVersion(value => value + 1);
    return true;
  }, [rootRef, resetKey]);
  const alignBody = useCallback(() => {
    visiblePanes(rootRef.current).forEach(pane => pane.element.scrollTo({ top: contentMetrics(pane).start, behavior: 'instant' }));
    anchors.current = {};
    setCalibratedKey(null);
    setAlignmentVersion(value => value + 1);
  }, [rootRef]);
  const resetAlignment = useCallback(() => {
    anchors.current = {};
    setCalibratedKey(null);
    setAlignmentVersion(value => value + 1);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const ignored = new WeakMap<Element, number>();
    const observed = new WeakSet<Element>();
    const documents = new Set<Document>();
    const frames = new Map<HTMLIFrameElement, () => void>();
    let pending = 0;
    let resizing = 0;
    let progress: number | null = null;
    let driver: Element | null = null;
    const offsets = calibratedKey === resetKey ? anchors.current : {};

    function targets(): Element[] {
      return visiblePanes(root).map(pane => pane.element);
    }

    function metrics(element: Element) {
      const pane = visiblePanes(root).find(item => item.element === element);
      const body = pane ? contentMetrics(pane) : { start: 0, end: element.scrollHeight - element.clientHeight, maximum: element.scrollHeight - element.clientHeight };
      const start = Math.min(body.maximum, Math.max(0, body.start + (offsets[pane?.id || ''] || 0)));
      return { start, range: Math.max(1, body.end - start), maximum: body.maximum };
    }

    function ratio(element: Element): number {
      const body = metrics(element);
      return Math.min(1, (element.scrollTop - body.start) / body.range);
    }

    function move(element: Element, value: number) {
      const body = metrics(element);
      const top = Math.round(Math.min(body.maximum, Math.max(0, body.start + value * body.range)));
      if (Math.abs(element.scrollTop - top) < 2) return;
      ignored.set(element, top);
      element.scrollTo({ top, behavior: 'instant' });
    }

    function onScroll(event: Event) {
      const visible = targets();
      if (visible.length < 2) return;
      const source = visible.find(element => element === event.target || element.ownerDocument === event.target);
      if (!source || source.scrollHeight <= source.clientHeight) return;
      const expected = ignored.get(source);
      ignored.delete(source);
      if (expected !== undefined && Math.abs(source.scrollTop - expected) < 2) return;
      if (pending) window.cancelAnimationFrame(pending);
      pending = window.requestAnimationFrame(() => {
        pending = 0;
        driver = source;
        progress = ratio(source);
        targets().filter(element => element !== source).forEach(element => move(element, progress!));
      });
    }

    const sizes = new ResizeObserver(() => {
      if (progress === null || resizing) return;
      resizing = window.requestAnimationFrame(() => {
        resizing = 0;
        const visible = targets();
        if (visible.length < 2 || progress === null) return;
        if (driver && visible.includes(driver)) progress = ratio(driver);
        visible.filter(element => element !== driver).forEach(element => move(element, progress!));
      });
    });

    function observe(element: Element | null) {
      if (!element || observed.has(element)) return;
      observed.add(element);
      sizes.observe(element);
    }

    function attachDocument(doc: Document | null) {
      if (!doc) return;
      if (!documents.has(doc)) {
        documents.add(doc);
        doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
      }
      observe(doc.body);
    }

    function attach() {
      if (!root) return;
      root.querySelectorAll('[data-scroll-body]').forEach(body => observe(body.firstElementChild));
      root.querySelectorAll('iframe').forEach(frame => {
        const loaded = () => {
          try { attachDocument(frame.contentDocument); } catch { /* 只访问博客同源页面。 */ }
        };
        loaded();
        if (!frames.has(frame)) {
          frames.set(frame, loaded);
          frame.addEventListener('load', loaded);
        }
      });
    }

    root.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const mutations = new MutationObserver(attach);
    mutations.observe(root, { childList: true, subtree: true });
    attach();
    return () => {
      root.removeEventListener('scroll', onScroll, true);
      documents.forEach(doc => doc.removeEventListener('scroll', onScroll, true));
      frames.forEach((listener, frame) => frame.removeEventListener('load', listener));
      mutations.disconnect();
      sizes.disconnect();
      window.cancelAnimationFrame(pending);
      window.cancelAnimationFrame(resizing);
    };
  }, [rootRef, enabled, resetKey, calibratedKey, alignmentVersion]);

  return { calibrate, alignBody, resetAlignment, calibrated: calibratedKey === resetKey };
}
