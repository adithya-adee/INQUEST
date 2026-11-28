"use client";

import { useId, useRef } from "react";
import type { Asset } from "@/lib/shared/catalog";
import s from "./PackPicker.module.css";

/** The two packs the demo uses are always visible; the rest sit behind "More test packs". */
export function PackPicker({
  asset,
  value,
  onChange,
  onUpload,
  disabled,
}: {
  asset: Asset;
  value: string;
  onChange: (key: string) => void;
  onUpload: (form: FormData) => void;
  disabled: boolean;
}) {
  const name = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [first, second, ...rest] = asset.scenarios;
  const main = [first, second].filter((x) => x !== undefined);
  const restSelected = rest.some((r) => r.key === value);

  const upload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const form = new FormData();
    form.append("assetId", asset.id);
    let manifest = false;
    for (const f of Array.from(files)) {
      if (f.name === "manifest.json") {
        form.append("manifest", f, f.name);
        manifest = true;
      } else {
        form.append("file", f, f.name);
      }
    }
    if (!manifest) {
      window.alert("Choose the pack's manifest.json together with its PDFs.");
      return;
    }
    onUpload(form);
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <fieldset className={s.picker} disabled={disabled}>
      <legend className={s.legend}>Evidence pack</legend>
      <div className={s.options}>
        {main.map((sc) => (
          <label key={sc.key} className={`${s.option} ${value === sc.key ? s.checked : ""}`}>
            <input type="radio" name={name} value={sc.key} checked={value === sc.key} onChange={() => onChange(sc.key)} />
            <span className={s.optionText}>
              <span className={s.optionLabel}>{sc.label}</span>
              <span className={s.optionNote}>{sc.note}</span>
            </span>
          </label>
        ))}
      </div>
      <details className={s.more} open={restSelected || undefined}>
        <summary>More test packs</summary>
        <div className={s.moreBody}>
          {rest.length > 0 && (
            <label className={s.selectLabel}>
              <span>Other forgeries</span>
              <select value={restSelected ? value : ""} onChange={(e) => e.target.value && onChange(e.target.value)}>
                <option value="">Choose a pack</option>
                {rest.map((sc) => (
                  <option key={sc.key} value={sc.key}>
                    {sc.label}: {sc.note}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className={s.selectLabel}>
            <span>Upload a pack (manifest.json and PDFs)</span>
            <input ref={fileRef} type="file" multiple accept=".json,.pdf,application/json,application/pdf" onChange={(e) => upload(e.target.files)} />
          </label>
        </div>
      </details>
    </fieldset>
  );
}
