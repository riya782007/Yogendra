"use client";
import { useState } from "react";

const WORKER = "https://bd-media.kborse702.workers.dev/storage/v1/object/public/";
/** Same photo through this site (netlify.toml /api/media/*). */
const viaSite = (src: string) => (src.startsWith(WORKER) ? `/api/media/${src.slice(WORKER.length)}` : src);
/** A ~3 KB thumbnail made by Netlify's image CDN from the same-site copy (Next's /_next/image). */
const thumb = (src: string, w: number) =>
  src.startsWith(WORKER) ? `/_next/image?url=${encodeURIComponent(viaSite(src))}&w=${w}&q=70` : src;

/**
 * Small product photo for admin lists. The catalogue used to load 25 full-size (~250 KB) photos from
 * the media Worker; on the owner's shop PC the boxes stayed empty (Dec 2026). Now each box loads a tiny
 * thumbnail from this same site, then falls back to the full photo, then to the same-site proxy, then
 * shows "Retry". The photo is visible without JavaScript (no fade-in that needs React to run).
 */
export function Thumb({ src, alt, small }: { src: string; alt: string; small?: boolean }) {
  const [attempt, setAttempt] = useState(0); // 0 = thumbnail, 1 = full photo, 2 = via site, 3 = give up
  const urls = [thumb(src, small ? 96 : 128), src, viaSite(src)];
  if (attempt > 2) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); setAttempt(0); }}
        className={`w-full h-full flex items-center justify-center text-center leading-tight text-muted px-0.5 ${small ? "text-[8px]" : "text-[9px]"}`}>
        Photo didn&apos;t load · Retry
      </button>
    );
  }
  const url = urls[attempt];
  return (
    <span className="relative block w-full h-full">
      <span className="absolute inset-0 animate-pulse bg-sand/40" aria-hidden />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={url} src={url} alt={alt} decoding="async"
        onError={() => setAttempt((a) => a + 1)}
        className="relative w-full h-full object-cover" />
    </span>
  );
}
