"use client";
import { useEffect, useState } from "react";

const WORKER = "https://bd-media.kborse702.workers.dev/storage/v1/object/public/";
/** Same photo through this site (netlify.toml /api/media/*) for connections that block workers.dev. */
const viaSite = (src: string) => (src.startsWith(WORKER) ? `/api/media/${src.slice(WORKER.length)}` : src);

/**
 * Small product photo for admin lists. Photos come from the media Worker on *.workers.dev, which some
 * Indian ISPs block or stall (Dec 2026: the owner's shop PC showed empty boxes). So: try the Worker;
 * if it errors or hasn't loaded in 6 seconds, load the same photo through this site instead; if that
 * also fails, show "Retry". (Not lazy: the 6-second timer must only run on photos that are actually loading.)
 */
export function Thumb({ src, alt, small }: { src: string; alt: string; small?: boolean }) {
  const [attempt, setAttempt] = useState(0); // 0 = Worker, 1 = via site, 2 = via site again, 3 = give up
  const [loaded, setLoaded] = useState(false);
  const failed = attempt > 2;
  const url = attempt === 0 ? src : `${viaSite(src)}${attempt === 2 ? `${src.includes("?") ? "&" : "?"}r=2` : ""}`;

  useEffect(() => {
    if (loaded || attempt !== 0 || viaSite(src) === src) return;
    const t = setTimeout(() => setAttempt((a) => (a === 0 ? 1 : a)), 6000);
    return () => clearTimeout(t);
  }, [loaded, attempt, src]);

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
      <img key={url} src={url} alt={alt} decoding="async"
        // A photo that finished before React attached onLoad would otherwise stay hidden.
        ref={(el) => { if (el && el.complete && el.naturalWidth > 0 && !loaded) setLoaded(true); }}
        onLoad={() => setLoaded(true)}
        onError={() => setAttempt((a) => a + 1)}
        className={`w-full h-full object-cover transition-opacity ${loaded ? "opacity-100" : "opacity-0"}`} />
    </span>
  );
}
