"use client";

import { useState } from "react";
import s from "./ResetButton.module.css";

export function ResetButton() {
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    if (!window.confirm("Reset the demo? This restores the listed state.")) return;
    setBusy(true);
    try {
      const res = await fetch("/api/reset", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        window.alert(body.message ?? "Reset failed.");
        return;
      }
      window.location.reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={s.reset} onClick={reset} disabled={busy}>
      {busy ? "Resetting…" : "Reset demo"}
    </button>
  );
}
