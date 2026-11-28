import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Fonts come from installed Fontsource packages (OFL-1.1), so nothing is fetched from the
// network at build or dev time: a fresh clone renders the same offline.
const sans = localFont({
  src: "../node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2",
  weight: "400 900",
  variable: "--font-sans",
  display: "swap",
});
const mono = localFont({
  src: [
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2", weight: "400" },
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2", weight: "500" },
  ],
  variable: "--font-mono",
  display: "swap",
});
// Display face for headings, card names and the blocked stamp.
const shrikhand = localFont({
  src: "../node_modules/@fontsource/shrikhand/files/shrikhand-latin-400-normal.woff2",
  weight: "400",
  variable: "--font-shrikhand",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Tidemark, checked by INQUEST",
  description: "Graded cards and property with verified evidence, enforced on Solana.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${shrikhand.variable}`}>
      <body>{children}</body>
    </html>
  );
}
