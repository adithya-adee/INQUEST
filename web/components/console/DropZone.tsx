"use client";

// Drop a pack (.zip) here, or choose a file. The whole zone is the file input's label, so it works
// with a keyboard and a screen reader as well as drag and drop. Size and type are checked here only
// to save a round trip; the server checks everything again.
import { useId, useState, type DragEvent } from "react";
import { UNZIP_MAX_BYTES, mb, mbLimit, tooLargeMessage } from "@/lib/shared/upload";
import s from "./Console.module.css";

/** A client-side pre-check against the server's limit (passed down from the page): the same wording as the server. */
export function precheck(file: File, maxBytes: number = UNZIP_MAX_BYTES): string | null {
  if (!/\.zip$/i.test(file.name)) return `${file.name} isn't a .zip. Zip the pack's manifest.json and PDFs and try again.`;
  if (file.size > maxBytes) return tooLargeMessage(file.size, maxBytes);
  return null;
}

export function DropZone({
  file,
  disabled,
  onFile,
  onReject,
  maxBytes = UNZIP_MAX_BYTES,
}: {
  file: File | null;
  /** The server's upload limit (MAX_UPLOAD_MB; 4 MB on Vercel, 20 MB otherwise). */
  maxBytes?: number;
  disabled: boolean;
  onFile: (f: File) => void;
  onReject: (message: string) => void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);

  const take = (f: File | undefined) => {
    if (!f) return;
    const problem = precheck(f, maxBytes);
    if (problem) onReject(problem);
    else onFile(f);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    if (e.dataTransfer.files.length > 1) {
      onReject("Drop one zip at a time: one zip is one evidence pack.");
      return;
    }
    take(e.dataTransfer.files[0]);
  };

  return (
    <label
      htmlFor={id}
      className={`${s.drop} ${over ? s.dropOver : ""} ${file ? s.dropHas : ""} ${disabled ? s.dropDisabled : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <input
        id={id}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <DropGlyph />
      <span className={s.dropMain}>
        {over ? "Drop to upload" : file ? file.name : "Drop a pack (.zip) here, or choose a file"}
      </span>
      <span className={s.dropSub}>
        {file ? `${mb(file.size)}. Choose another file to replace it.` : `manifest.json and the PDFs at the top level, up to ${mbLimit(maxBytes)}.`}
      </span>
    </label>
  );
}

/** A small stack of sheets: what goes in the zip. */
function DropGlyph() {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden className={s.dropGlyph}>
      <rect x="9" y="6" width="22" height="28" rx="3" fill="none" stroke="currentColor" strokeWidth="2" transform="rotate(-8 20 20)" />
      <rect x="13" y="9" width="22" height="28" rx="3" fill="var(--surface)" stroke="currentColor" strokeWidth="2" />
      <path d="M18 17h12M18 22h12M18 27h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
