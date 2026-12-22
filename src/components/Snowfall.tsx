"use client";

import { useEffect, useRef } from "react";

/**
 * 圣诞下雪效果（季节性，自动过期）。
 *
 * 截止逻辑：按访客本地日期，2026-12-26 当天仍下雪，
 * 2026-12-27 本地时间 00:00 起不再渲染，跨过截止点也会自动停。
 * 轻量 canvas 实现，不引第三方库；pointer-events-none 不挡点击；
 * 手机端减少雪花数量；prefers-reduced-motion 时直接关闭。
 */
const SNOW_END_LOCAL = new Date(2026, 11, 27, 0, 0, 0, 0);

type Flake = {
  x: number;
  y: number;
  radius: number;
  speed: number;
  drift: number;
  phase: number;
  opacity: number;
};

export default function Snowfall() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (Date.now() >= SNOW_END_LOCAL.getTime()) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reducedMotion.matches) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let rafId = 0;
    let running = true;

    const createFlakes = () => {
      const isMobile = width < 640;
      const count = isMobile
        ? Math.min(45, Math.max(24, Math.floor(width / 10)))
        : Math.min(110, Math.max(60, Math.floor(width / 14)));
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: 1 + Math.random() * 2.4,
        speed: 0.35 + Math.random() * 0.85,
        drift: 0.25 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
        opacity: 0.35 + Math.random() * 0.55,
      }));
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      createFlakes();
    };

    const tick = (time: number) => {
      if (!running) return;
      if (Date.now() >= SNOW_END_LOCAL.getTime()) {
        ctx.clearRect(0, 0, width, height);
        running = false;
        return;
      }
      ctx.clearRect(0, 0, width, height);
      for (const flake of flakes) {
        flake.y += flake.speed;
        flake.phase += 0.008;
        flake.x += Math.sin(flake.phase + time * 0.0004) * flake.drift * 0.35;
        if (flake.y > height + 6) {
          flake.y = -6;
          flake.x = Math.random() * width;
        }
        if (flake.x < -6) flake.x = width + 6;
        if (flake.x > width + 6) flake.x = -6;
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        // 浅蓝灰雪花：白底与深色底上都能看见，又不抢正文。
        ctx.fillStyle = `rgba(148, 184, 220, ${flake.opacity})`;
        ctx.fill();
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const onReducedMotionChange = () => {
      if (reducedMotion.matches) {
        running = false;
        window.cancelAnimationFrame(rafId);
        ctx.clearRect(0, 0, width, height);
      }
    };

    resize();
    rafId = window.requestAnimationFrame(tick);
    window.addEventListener("resize", resize);
    reducedMotion.addEventListener("change", onReducedMotionChange);

    return () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      reducedMotion.removeEventListener("change", onReducedMotionChange);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40"
    />
  );
}
