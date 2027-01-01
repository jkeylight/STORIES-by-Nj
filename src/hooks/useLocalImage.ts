import { useState, useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { readFile, BaseDirectory } from "@tauri-apps/plugin-fs";

// Zero base64 (project rule): bytes go file -> Blob -> Object URL, and the
// renderer handles the image natively.

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};

function mimeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  return MIME[ext] ?? "application/octet-stream";
}

/**
 * Reads a local image into an Object URL. Three fixes over the naive
 * version: (1) Blob wraps the Uint8Array directly — `.buffer` can be a view
 * into a LARGER buffer; (2) a `cancelled` flag revokes URLs created after
 * unmount (the scroll-recycle case a grid hits constantly); (3) MIME is
 * derived from the extension, not hardcoded to jpeg.
 */
export function useLocalImage(relativePath: string | null) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!relativePath || !isTauri()) {
      // No Tauri fs bridge in a plain browser — treat as "no image"
      // instead of a cryptic invoke error in the console.
      setImageUrl(null);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    (async () => {
      try {
        const bytes = await readFile(relativePath, {
          baseDir: BaseDirectory.AppData,
        });
        const blob = new Blob([bytes], { type: mimeFor(relativePath) });
        const url = URL.createObjectURL(blob);
        if (cancelled) {
          // Effect tore down while reading — never leak the URL.
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setImageUrl(url);
      } catch (error) {
        console.error("Failed to load local image:", error);
        if (!cancelled) setImageUrl(null);
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [relativePath]);

  return imageUrl;
}
