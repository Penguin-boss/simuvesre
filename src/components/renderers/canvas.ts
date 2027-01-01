import { useEffect, useRef } from 'react';

export type DrawFn = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;

/**
 * Sets up a crisp device-pixel-ratio canvas and redraws whenever `deps` change
 * or the element is resized. The ResizeObserver and listeners are removed on
 * unmount, so animation loops and observers never leak.
 */
export function useCanvas(draw: DrawFn, deps: unknown[]) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const renderRef = useRef<() => void>(() => undefined);
  const sizeRef = useRef<{ width: number; height: number; dpr: number } | null>(null);
  const visibleRef = useRef(true);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      return { width: rect.width, height: rect.height, dpr: Math.min(window.devicePixelRatio || 1, 2) };
    };
    const render = () => {
      if (!canvas.isConnected || !visibleRef.current) return;
      // Reuse the last measured size so 60 fps redraws never force layout.
      const size = sizeRef.current ?? measure();
      if (size.width < 2 || size.height < 2) return;
      const pixelWidth = Math.max(1, Math.round(size.width * size.dpr));
      const pixelHeight = Math.max(1, Math.round(size.height * size.dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      ctx.clearRect(0, 0, size.width, size.height);
      drawRef.current(ctx, size.width, size.height);
    };
    const update = () => {
      sizeRef.current = measure();
      render();
    };
    renderRef.current = render;
    update();
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    window.addEventListener('resize', update);
    let intersection: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      intersection = new IntersectionObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        visibleRef.current = entry.isIntersecting;
        if (entry.isIntersecting) render();
      }, { threshold: 0 });
      intersection.observe(canvas);
    }
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => renderRef.current()).catch(() => undefined);
    }
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      intersection?.disconnect();
      renderRef.current = () => undefined;
    };
  }, []);

  // Redraw when simulation time or data changes. `deps` is provided by each renderer.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    renderRef.current();
  }, deps);

  return canvasRef;
}

export const COLORS = {
  accent: '#70D9F5',
  violet: '#D4B1FC',
  success: '#8BE1B5',
  warning: '#FFCD87',
  danger: '#FFA1AF',
  pink: '#F7A7DD',
  blue: '#A6C0FF',
  ink: '#F1F6FF',
  muted: '#ACBEDA',
  grid: 'rgba(172, 190, 218, 0.14)',
  gridStrong: 'rgba(172, 190, 218, 0.26)',
};

export const CLUSTER_COLORS = [COLORS.accent, COLORS.violet, COLORS.success, COLORS.warning, COLORS.pink, COLORS.blue, COLORS.danger, '#D6E793'];

/** Convert #RRGGBB to rgba(r,g,b,a). */
export function rgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const value = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(value, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: { color?: string; bg?: string; border?: string; align?: 'left' | 'right' | 'center'; font?: string; paddingX?: number; paddingY?: number } = {},
): number {
  const font = options.font ?? '500 11px "JetBrains Mono Variable", ui-monospace, monospace';
  ctx.save();
  ctx.font = font;
  const textWidth = ctx.measureText(text).width;
  const padX = options.paddingX ?? 9;
  const padY = options.paddingY ?? 5;
  const w = textWidth + padX * 2;
  const h = 22;
  let left = x;
  if (options.align === 'right') left = x - w;
  else if (options.align === 'center') left = x - w / 2;
  roundedRectPath(ctx, left, y, w, h, 7);
  ctx.fillStyle = options.bg ?? 'rgba(8, 13, 24, 0.72)';
  ctx.fill();
  ctx.strokeStyle = options.border ?? 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = options.color ?? COLORS.ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + padX, y + h / 2 + 0.5);
  ctx.restore();
  return w;
}

export function drawArrow(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  lineWidth = 2,
  headSize = 9,
): void {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length < 0.5) return;
  const head = Math.min(headSize, length * 0.45);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2 - Math.cos(angle) * head * 0.8, y2 - Math.sin(angle) * head * 0.8);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawAxisLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: { color?: string; align?: CanvasTextAlign; baseline?: CanvasTextBaseline; font?: string } = {},
): void {
  ctx.save();
  ctx.font = options.font ?? '500 11px "Inter Variable", Inter, system-ui, sans-serif';
  ctx.fillStyle = options.color ?? COLORS.muted;
  ctx.textAlign = options.align ?? 'left';
  ctx.textBaseline = options.baseline ?? 'middle';
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function niceStep(span: number, targetTicks: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, targetTicks);
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

/** Formats a number compactly for canvas tick labels. */
export function tickLabel(value: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step)) + (step < 1 ? 0 : 0));
  const abs = Math.abs(value);
  if (abs >= 10000) return `${(value / 1000).toFixed(0)}k`;
  return value.toFixed(decimals);
}

/** Marker shapes let clusters remain distinguishable without relying on colour alone. */
export function drawMarker(
  ctx: CanvasRenderingContext2D,
  shape: number,
  x: number,
  y: number,
  size: number,
  fill: string,
  stroke = 'rgba(8, 13, 24, 0.85)',
  lineWidth = 1.2,
): void {
  const variant = ((shape % 6) + 6) % 6;
  ctx.save();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  if (variant === 0) {
    ctx.arc(x, y, size, 0, Math.PI * 2);
  } else if (variant === 1) {
    ctx.rect(x - size * 0.9, y - size * 0.9, size * 1.8, size * 1.8);
  } else if (variant === 2) {
    ctx.moveTo(x, y - size * 1.15);
    ctx.lineTo(x + size, y + size * 0.85);
    ctx.lineTo(x - size, y + size * 0.85);
    ctx.closePath();
  } else if (variant === 3) {
    ctx.moveTo(x, y - size * 1.15);
    ctx.lineTo(x + size * 1.15, y);
    ctx.lineTo(x, y + size * 1.15);
    ctx.lineTo(x - size * 1.15, y);
    ctx.closePath();
  } else if (variant === 4) {
    const s = size * 0.85;
    for (let i = 0; i < 5; i += 1) {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
      const px = x + Math.cos(angle) * s * 1.15;
      const py = y + Math.sin(angle) * s * 1.15;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else {
    ctx.moveTo(x - size, y - size);
    ctx.lineTo(x + size, y + size);
    ctx.moveTo(x + size, y - size);
    ctx.lineTo(x - size, y + size);
  }
  ctx.fill();
  if (variant !== 5) ctx.stroke();
  ctx.restore();
}

export function linePath(ctx: CanvasRenderingContext2D, points: Array<{ x: number; y: number }>, breakOnGap = false): void {
  ctx.beginPath();
  let started = false;
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      started = false;
      continue;
    }
    if (!started) {
      ctx.moveTo(pt.x, pt.y);
      started = true;
    } else {
      ctx.lineTo(pt.x, pt.y);
    }
    if (breakOnGap) started = started;
  }
}
