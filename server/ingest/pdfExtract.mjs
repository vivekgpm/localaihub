/**
 * Local PDF text extractor (Technical Spec §4, §8.3).
 * Uses `pdfjs-dist` legacy build in-memory on the local backend — zero cloud
 * uploads, zero temp files written to disk.
 *
 * Groups text items by baseline Y coordinate and sorts left-to-right by X so
 * tabular PDFs (Indian lab reports, bank statements) keep columns on one line.
 */

function groupItemsIntoLines(items) {
  const rows = [];
  for (const item of items) {
    if (!item || typeof item.str !== "string") continue;
    const text = item.str.trim();
    if (!text) continue;
    const x = Array.isArray(item.transform) ? Number(item.transform[4] ?? 0) : 0;
    const y = Array.isArray(item.transform) ? Number(item.transform[5] ?? 0) : 0;

    let row = rows.find((r) => Math.abs(r.y - y) <= 3.5);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x, text });
  }

  // PDF Y axis grows upward: sort top-to-bottom descending Y, left-to-right ascending X.
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((r) =>
      r.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.text)
        .join("  ")
        .trim()
    )
    .filter(Boolean);
}

export async function extractPdfLines({ bytes, password = "" }) {
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    password: password || undefined,
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  });

  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    if (err?.name === "PasswordException") {
      const wrong = err.code === 2;
      return {
        ok: false,
        needsPassword: true,
        error: wrong
          ? "Incorrect PDF password. Please try again."
          : "This PDF is password-protected. Enter the password to unlock it locally.",
      };
    }
    return {
      ok: false,
      needsPassword: false,
      error: `Could not read PDF: ${err?.message ?? String(err)}`,
    };
  }

  try {
    const allLines = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const pageLines = groupItemsIntoLines(content.items ?? []);
      allLines.push(...pageLines);
    }
    const text = allLines.join("\n");
    return {
      ok: true,
      pages: doc.numPages,
      lines: allLines,
      text,
      scannedLikely: text.trim().length < 20,
    };
  } finally {
    await doc.destroy?.();
  }
}
