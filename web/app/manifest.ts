import type { MetadataRoute } from "next";

// Web app manifest: name and icons for "Add to Home Screen" and browser UI.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "INQUEST",
    short_name: "INQUEST",
    description: "Evidence-backed verification for real-world assets, stamped on Solana.",
    start_url: "/",
    display: "standalone",
    background_color: "#341443",
    theme_color: "#341443",
    icons: [
      { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
      { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
