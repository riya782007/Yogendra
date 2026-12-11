"use client";
import { useEffect } from "react";

const WORKER = "https://bd-media.kborse702.workers.dev/storage/v1/object/public/";
const SITE = "/api/media/"; // netlify.toml proxies this to the Worker
const FLAG = "bd-media-via-site";
const WAIT_MS = 3000;
const REMEMBER_MS = 3 * 24 * 3600 * 1000; // a device whose connection stalls is remembered for 3 days

/**
 * Photos and videos are served by the Cloudflare Worker on *.workers.dev. On some connections (Dec 2026:
 * the owner's shop PC) small replies from it work but photos stall forever, so pages showed empty boxes.
 *
 * This watches every <img>/<video> pointing at the Worker. Once one is on screen, it gets 3 seconds; if
 * it hasn't loaded by then (or it errors), it is switched to the same photo through this site, and the
 * device uses the site copies straight away for the next 3 days. Visitors whose connection is fine never use the
 * site path, so it costs nothing extra for them. No JavaScript = the page simply behaves as before.
 */
export function MediaFallback() {
  useEffect(() => {
    // Remembered on the device (not just this tab), so a shared WhatsApp link opened later doesn't wait again.
    const read = () => { try { return Date.now() - Number(localStorage.getItem(FLAG) || 0) < REMEMBER_MS; } catch { return false; } };
    let viaSite = read();
    const swapUrl = (u: string) => (u.startsWith(WORKER) ? SITE + u.slice(WORKER.length) : u);

    const swap = (el: HTMLImageElement | HTMLVideoElement) => {
      if (el.dataset.bdSwapped) return;
      el.dataset.bdSwapped = "1";
      if (el instanceof HTMLImageElement) {
        if (el.srcset) el.srcset = el.srcset.split(",").map((part) => {
          const [u, ...rest] = part.trim().split(/\s+/);
          return [swapUrl(u), ...rest].join(" ");
        }).join(", ");
        if (el.src.startsWith(WORKER)) {
          // A resized copy (Netlify image CDN via /_next/image) sized to the box, not the ~250 KB original.
          const need = Math.round((el.clientWidth || 320) * (window.devicePixelRatio || 1));
          const w = [96, 128, 256, 384, 640, 750, 828, 1080].find((x) => x >= need) ?? 1080;
          const plain = swapUrl(el.src);
          el.addEventListener("error", () => { el.src = plain; }, { once: true });
          el.src = `/_next/image?url=${encodeURIComponent(plain)}&w=${w}&q=75`;
        }
      } else {
        let changed = false;
        if (el.src.startsWith(WORKER)) { el.src = swapUrl(el.src); changed = true; }
        el.querySelectorAll("source").forEach((s) => { if (s.src.startsWith(WORKER)) { s.src = swapUrl(s.src); changed = true; } });
        if (changed) el.load();
      }
    };
    const goSite = () => {
      if (!viaSite) { viaSite = true; try { localStorage.setItem(FLAG, String(Date.now())); } catch { /* private mode */ } }
      document.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video").forEach((el) => { if (usesWorker(el)) swap(el); });
    };
    const usesWorker = (el: Element) =>
      (el as HTMLImageElement).src?.startsWith(WORKER)
      || ((el as HTMLImageElement).srcset ?? "").includes(WORKER)
      || (el instanceof HTMLVideoElement && Array.from(el.querySelectorAll("source")).some((s) => s.src.startsWith(WORKER)));
    const loaded = (el: HTMLImageElement | HTMLVideoElement) =>
      // A video with preload="metadata" stops at readyState 1 on purpose, so that counts as loaded.
      el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : el.readyState >= 1;

    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const io = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const el = target as HTMLImageElement | HTMLVideoElement;
        if (!isIntersecting || timers.has(el)) continue;
        io.unobserve(el);
        if (loaded(el)) continue;
        timers.set(el, setTimeout(() => { if (!loaded(el) && usesWorker(el)) goSite(); }, WAIT_MS));
      }
    });
    const watch = (el: Element) => {
      if (!(el instanceof HTMLImageElement || el instanceof HTMLVideoElement) || el.dataset.bdWatched || !usesWorker(el)) return;
      el.dataset.bdWatched = "1";
      if (viaSite) { swap(el); return; }
      el.addEventListener("error", () => { if (usesWorker(el)) goSite(); }, { once: true });
      if (!loaded(el)) io.observe(el);
    };
    const scan = (root: ParentNode) => root.querySelectorAll("img, video").forEach(watch);

    scan(document);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "attributes") {
          // React changed the src (e.g. a colour swatch picked): treat it as a new photo.
          const el = m.target as HTMLElement;
          if (usesWorker(el)) { delete el.dataset.bdWatched; delete el.dataset.bdSwapped; watch(el); }
          continue;
        }
        m.addedNodes.forEach((n) => { if (n instanceof Element) { watch(n); scan(n); } });
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset"] });
    return () => { mo.disconnect(); io.disconnect(); timers.forEach(clearTimeout); };
  }, []);
  return null;
}
