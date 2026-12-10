import type { Metadata } from "next";
import "./globals.css";
import { Analytics } from "@/components/Analytics";
import { ToastProvider } from "@/components/ui/Toast";
import { MediaFallback } from "@/components/MediaFallback";

export const metadata: Metadata = {
  title: { default: "Blythe Diva — Premium Artificial Jewellery", template: "%s | Blythe Diva" },
  description: "Premium artificial jewellery — Kundan, Meenakari, Temple & more. Retail & wholesale from Blythe Diva.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap"
          rel="stylesheet"
        />
        {/* progressive-enhancement flag for scroll reveal */}
        <script dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js')" }} />
        <Analytics />
      </head>
      <body><ToastProvider>{children}</ToastProvider><MediaFallback /></body>
    </html>
  );
}
