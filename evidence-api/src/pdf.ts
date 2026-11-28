import { PDFDocument, StandardFonts } from "pdf-lib";
import { getDocumentProxy } from "unpdf";

/** Render "Key: Value" lines. Fixed dates so output bytes are reproducible. */
export async function renderPdf(heading: string, fields: Record<string, string>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  doc.setProducer("inquest make-packs");
  doc.setCreator("inquest make-packs");
  const page = doc.addPage([595, 842]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(heading, { x: 50, y: 780, size: 14, font: bold });
  let y = 740;
  for (const [k, v] of Object.entries(fields)) {
    page.drawText(`${k}: ${v}`, { x: 50, y, size: 11, font });
    y -= 20;
  }
  return doc.save({ useObjectStreams: false });
}

/** Extract lines (grouped by baseline) and parse "Key: Value" pairs. */
export async function extractFields(bytes: Uint8Array): Promise<Record<string, string>> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const fields: Record<string, string> = {};
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const lines = new Map<number, string[]>();
    for (const it of tc.items as { str: string; transform: number[] }[]) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5]);
      lines.set(y, [...(lines.get(y) ?? []), it.str]);
    }
    for (const [, parts] of [...lines].sort((a, b) => b[0] - a[0])) {
      const line = parts.join("");
      const i = line.indexOf(": ");
      if (i > 0) {
        const key = line.slice(0, i).trim();
        if (!(key in fields)) fields[key] = line.slice(i + 2).trim();
      }
    }
  }
  return fields;
}
