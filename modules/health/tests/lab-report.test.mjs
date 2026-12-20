import { afterEach, describe, expect, it } from "vitest";
import { createHubApp } from "../../../server/app.mjs";
import { extractReportDate, parseLabReportText } from "../../../server/ingest/labReportParser.mjs";

const apps = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

/** Builds a minimal valid single-page text PDF in memory (synthetic test only). */
function buildTinyPdf(lines) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const streamBody =
    "BT /F1 11 Tf 40 760 Td 16 TL " +
    lines.map((l, i) => `${i > 0 ? "T* " : ""}(${esc(l)}) Tj`).join(" ") +
    " ET";

  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(streamBody, "utf-8")} >> stream\n${streamBody}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf-8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf-8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf-8");
}

describe("Health lab report PDF extraction & parser", () => {
  it("extracts report dates from common Indian formats", () => {
    expect(extractReportDate("Reported On: 19/12/2026")).toBe("2026-12-19");
    expect(extractReportDate("Date: 2026-11-05")).toBe("2026-11-05");
    expect(extractReportDate("Sample date: 14 Dec 2026")).toBe("2026-12-14");
  });

  it("parses diagnostic lab lines with ranges, upper/lower bounds, and filters noise", () => {
    const sample = [
      "Patient Name: Synthetic Demo",
      "Age / Gender: 32 / F",
      "Reported On: 15/12/2026",
      "HbA1c                  5.4   %      4.0 - 5.6",
      "Vitamin D (25-OH)      21    ng/mL  30 - 100",
      "LDL Cholesterol        112   mg/dL  < 100",
      "HDL Cholesterol        48    mg/dL  > 40",
      "TSH                    2.45  mIU/L",
      "Page 1 of 2",
      "Dr. Example MBBS MD Pathologist",
    ].join("\n");

    const parsed = parseLabReportText(sample);
    expect(parsed.reportDate).toBe("2026-12-15");
    expect(parsed.markers.length).toBe(5);

    const hba1c = parsed.markers.find((m) => m.marker === "HbA1c");
    expect(hba1c).toMatchObject({ value: 5.4, unit: "%", refLow: 4.0, refHigh: 5.6, confidence: "high" });

    const ldl = parsed.markers.find((m) => m.marker === "LDL Cholesterol");
    expect(ldl).toMatchObject({ value: 112, unit: "mg/dL", refLow: 0, refHigh: 100 });

    const hdl = parsed.markers.find((m) => m.marker === "HDL Cholesterol");
    expect(hdl).toMatchObject({ value: 48, unit: "mg/dL", refLow: 40 });

    const tsh = parsed.markers.find((m) => m.marker === "TSH");
    expect(tsh).toMatchObject({ value: 2.45, unit: "mIU/L", confidence: "low" });
  });

  it("extracts and parses a real synthetic PDF buffer via health_parse_report_pdf", async () => {
    const pdfBuf = buildTinyPdf([
      "SYNTHETIC DIAGNOSTICS REPORT",
      "Date: 19/12/2026",
      "HbA1c 5.6 % 4.0 - 5.6",
      "Hemoglobin 13.8 g/dL 13.0 - 17.0",
      "Vitamin D 22 ng/mL 30 - 100",
    ]);

    const app = createHubApp({ inMemory: true });
    apps.push(app);
    const res = await app.dispatchCommand("health_parse_report_pdf", {
      base64Pdf: pdfBuf.toString("base64"),
      password: "",
    });

    expect(res.ok).toBe(true);
    expect(res.scanned_likely).toBe(false);
    expect(res.report_date).toBe("2026-12-19");
    expect(res.markers.map((m) => m.marker)).toEqual(["HbA1c", "Hemoglobin", "Vitamin D"]);
  });
});
