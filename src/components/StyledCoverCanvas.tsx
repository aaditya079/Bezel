import { useEffect, useRef, useState } from "react";
import { CoverStyle } from "../types";

interface StyledCoverCanvasProps {
  coverDataUrl: string | null;
  styleMode: CoverStyle;
  primaryColor: string;
  secondaryColor: string;
  title: string;
  artist: string;
  beat?: number;
}

const CODE_CHARS = ".:-=+*#%@01";

function liftRgb(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  if (max < 45) {
    const lift = 36 - max * 0.4;
    return [
      Math.min(255, Math.round(r + lift)),
      Math.min(255, Math.round(g + lift)),
      Math.min(255, Math.round(b + lift)),
    ];
  }
  return [r, g, b];
}

export function StyledCoverCanvas({
  coverDataUrl,
  styleMode,
  primaryColor,
  secondaryColor,
  title,
  artist,
  beat = 0,
}: StyledCoverCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderSize, setRenderSize] = useState(720);
  const [tilt, setTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [coverDataUrl]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || styleMode === "original") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const dim = Math.round(Math.max(entry.contentRect.width, entry.contentRect.height) * dpr);
        const clamped = Math.max(360, Math.min(1440, dim));
        setRenderSize((prev) => (Math.abs(prev - clamped) > 64 ? clamped : prev));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [styleMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !coverDataUrl || styleMode === "original") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const size = renderSize;
      canvas.width = size;
      canvas.height = size;

      const off = document.createElement("canvas");
      const grid =
        styleMode === "halftone"
          ? 48
          : styleMode === "matrix"
          ? 50
          : styleMode === "crossweave"
          ? 40
          : 64;
      off.width = grid;
      off.height = grid;
      const octx = off.getContext("2d");
      if (!octx) return;
      octx.drawImage(img, 0, 0, grid, grid);
      const data = octx.getImageData(0, 0, grid, grid).data;

      ctx.fillStyle = "#060609";
      ctx.fillRect(0, 0, size, size);

      const cell = size / grid;
      const beatScale = 1 + beat * 0.16;

      if (styleMode === "halftone") {
        for (let y = 0; y < grid; y++) {
          for (let x = 0; x < grid; x++) {
            const idx = (y * grid + x) * 4;
            const [r, g, b] = liftRgb(data[idx], data[idx + 1], data[idx + 2]);
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            const radius = Math.min(cell * 0.48, Math.max(1.4, cell * 0.42 * (0.28 + lum * 0.72) * beatScale));
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            ctx.beginPath();
            ctx.arc((x + 0.5) * cell, (y + 0.5) * cell, radius, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (styleMode === "matrix") {
        ctx.font = `bold ${Math.floor(cell * 0.95)}px Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let y = 0; y < grid; y++) {
          for (let x = 0; x < grid; x++) {
            const idx = (y * grid + x) * 4;
            const [r, g, b] = liftRgb(data[idx], data[idx + 1], data[idx + 2]);
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            const ch = CODE_CHARS[Math.min(CODE_CHARS.length - 1, Math.floor(lum * CODE_CHARS.length))];
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            ctx.fillText(ch, (x + 0.5) * cell, (y + 0.5) * cell);
          }
        }
      } else if (styleMode === "crossweave") {
        ctx.lineWidth = Math.max(2.0, cell * 0.18 * beatScale);
        ctx.lineCap = "round";
        const pad = cell * 0.16;
        for (let y = 0; y < grid; y++) {
          for (let x = 0; x < grid; x++) {
            const idx = (y * grid + x) * 4;
            const [r, g, b] = liftRgb(data[idx], data[idx + 1], data[idx + 2]);
            ctx.strokeStyle = `rgb(${r},${g},${b})`;
            const x0 = x * cell + pad;
            const y0 = y * cell + pad;
            const x1 = (x + 1) * cell - pad;
            const y1 = (y + 1) * cell - pad;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.moveTo(x1, y0);
            ctx.lineTo(x0, y1);
            ctx.stroke();
          }
        }
      } else if (styleMode === "poster") {
        // LED bulb matrix + duotone editorial overlay
        for (let y = 0; y < grid; y++) {
          for (let x = 0; x < grid; x++) {
            const idx = (y * grid + x) * 4;
            const [r, g, b] = liftRgb(data[idx], data[idx + 1], data[idx + 2]);
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            ctx.fillRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
          }
        }

        const grad = ctx.createLinearGradient(0, 0, size, size);
        grad.addColorStop(0, primaryColor);
        grad.addColorStop(1, secondaryColor);
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);
        ctx.globalAlpha = 1;

        const darkGrad = ctx.createLinearGradient(0, size * 0.35, 0, size);
        darkGrad.addColorStop(0, "rgba(0,0,0,0.08)");
        darkGrad.addColorStop(1, "rgba(0,0,0,0.92)");
        ctx.fillStyle = darkGrad;
        ctx.fillRect(0, 0, size, size);

        ctx.fillStyle = "#ffffff";
        ctx.font = `800 ${Math.round(size * 0.075)}px Inter, Segoe UI, sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(title.slice(0, 22) || "Bezel", size * 0.06, size - size * 0.12);
        ctx.fillStyle = "rgba(255,255,255,0.72)";
        ctx.font = `600 ${Math.round(size * 0.04)}px Inter, Segoe UI, sans-serif`;
        ctx.fillText(artist.slice(0, 28), size * 0.06, size - size * 0.055);
      }
    };
    img.onerror = () => {
      if (!cancelled) setImgError(true);
    };
    img.src = coverDataUrl;

    return () => {
      cancelled = true;
    };
  }, [coverDataUrl, styleMode, primaryColor, secondaryColor, title, artist, renderSize, beat]);

  const handleMove = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({ rx: -ny * 6, ry: nx * 6 });
  };

  const resetTilt = () => setTilt({ rx: 0, ry: 0 });

  const tiltStyle = {
    transform: `perspective(800px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
    transition: "transform 0.18s ease-out",
  };

  if (!coverDataUrl || imgError) {
    return <div className="cover-placeholder art-fallback" />;
  }

  if (styleMode === "original") {
    return (
      <img
        className="art-original-img"
        src={coverDataUrl}
        alt={title}
        style={tiltStyle}
        onError={() => setImgError(true)}
        onMouseMove={handleMove}
        onMouseLeave={resetTilt}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className="art-styled-canvas"
      style={tiltStyle}
      onMouseMove={handleMove}
      onMouseLeave={resetTilt}
    />
  );
}
