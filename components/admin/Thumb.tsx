"use client";
import { useState } from "react";

/**
 * Small product photo for admin lists. The photos are full-size (~1200px) files from the media
 * Worker, so a list of 25 of them loaded all at once on a slow shop connection showed empty boxes
 * for a long time (Dec 2026). Now only the rows on screen load (lazy), and a photo that fails is
 * retried twice before showing "Retry".
 */
export function Thumb({ src, alt, small }: { src: string; alt: string; small?: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const failed = attempt > 2;
  const url = attempt === 0 ? src : `${src}${src.includes("?") ? "&" : "?"}r=${attempt}`;
  if (failed) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); setLoaded(false); setAttempt(1); }}
        className={`w-full h-full flex items-center justify-center text-center leading-tight text-muted px-0.5 ${small ? "text-[8px]" : "text-[9px]"}`}>
        Photo didn&apos;t load · Retry
      </button>
    );
  }
  return (
    <span className="relative block w-full h-full">
      {!loaded && <span className="absolute inset-0 animate-pulse bg-sand/40" aria-hidden />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={url} src={url} alt={alt} loading="lazy" decoding="async"
        // A photo that finished before React attached onLoad would otherwise stay hidden.
        ref={(el) => { if (el && el.complete && el.naturalWidth > 0 && !loaded) setLoaded(true); }}
        onLoad={() => setLoaded(true)}
        onError={() => setAttempt((a) => a + 1)}
        className={`w-full h-full object-cover transition-opacity ${loaded ? "opacity-100" : "opacity-0"}`} />
    </span>
  );
}
