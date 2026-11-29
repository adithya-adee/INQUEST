"use client";

// "Inspect a pack": the Console's intake, in a modal dialog. The drop zone and the samples live here,
// so the page itself is only the inspection. Choosing is the intent: a valid zip or a sample's Use
// tells the parent, which closes the dialog and starts the inspection. An error keeps (or reopens)
// the dialog with the message under the drop zone.
//
// A native <dialog> opened with showModal(): the top layer, a backdrop and an inert page come from
// the browser. On top of that, by hand (so it works the same everywhere, tests included): Tab wraps
// inside, Esc and a backdrop click close, focus goes back to the opener, the page doesn't scroll.
import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { DropZone } from "./DropZone";
import { SampleList, type SampleRow } from "./SampleList";
import s from "./PackDialog.module.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where Tab should go from `active`, wrapping at either end; null to let the browser move on. */
export function wrapTarget<T>(items: readonly T[], active: T | null, back: boolean): T | null {
  if (!items.length) return null;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const i = active === null ? -1 : items.indexOf(active);
  if (i === -1) return back ? last : first;
  if (back && i === 0) return last;
  if (!back && i === items.length - 1) return first;
  return null;
}

export function PackDialog({
  open,
  onClose,
  returnFocus,
  samples,
  error,
  onFile,
  onReject,
  onSample,
  maxUploadBytes,
}: {
  open: boolean;
  onClose: () => void;
  /** The button that opens the dialog; focus goes back to it on close. */
  returnFocus: RefObject<HTMLElement | null>;
  samples: SampleRow[];
  error: string | null;
  onFile: (f: File) => void;
  onReject: (message: string) => void;
  onSample: (file: string) => void;
  /** The server's upload limit, for the drop zone's copy and pre-check. */
  maxUploadBytes?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>(FOCUSABLE)?.focus();
      const root = document.documentElement;
      const before = root.style.overflow;
      root.style.overflow = "hidden";
      return () => {
        root.style.overflow = before;
      };
    }
    if (!open && d.open) d.close();
  }, [open]);

  // Back to the opener once the dialog has closed (after the parent re-rendered, so after an
  // inspection starts this is the "Inspect another pack" button in the head row).
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) returnFocus.current?.focus();
    wasOpen.current = open;
  }, [open, returnFocus]);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const next = wrapTarget(items, document.activeElement as HTMLElement | null, e.shiftKey);
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  // A click on the dialog element itself is a click on the backdrop: the panel fills the box.
  const onClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={onClick}
    >
      <div className={s.panel}>
        <header className={s.head}>
          <h2 id={titleId} className={`display ${s.title}`}>
            Inspect a pack
          </h2>
          <button type="button" className={s.close} onClick={onClose}>
            <CloseGlyph />
            Close
          </button>
        </header>
        <p id={descId} className={s.lede}>
          Drop a zip or use a sample. The inspection starts as soon as you choose.
        </p>
        <DropZone file={null} disabled={false} onFile={onFile} onReject={onReject} {...(maxUploadBytes ? { maxBytes: maxUploadBytes } : {})} />
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
        <SampleList samples={samples} disabled={false} onUse={onSample} />
      </div>
    </dialog>
  );
}

function CloseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
