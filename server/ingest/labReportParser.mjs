/**
 * Deterministic lab report text parser (Indian diagnostic report layouts).
 * Parses structured lines extracted from PDFs (or pasted text) into candidate
 * lab markers for user review — never silently saved without confirmation.
 */

const MONTH_MAP = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

const KNOWN_UNITS =
  "(?:mg\\/dL|mg\\/dl|g\\/dL|g\\/dl|ng\\/mL|ng\\/ml|pg\\/mL|pg\\/ml|mIU\\/L|uIU\\/mL|µIU\\/mL|IU\\/L|U\\/L|mmol\\/L|umol\\/L|%|cells\\/cumm|mill\\/cumm|lakhs\\/cumm|fL|pg|sec|mm\\/hr|mg\\/L|g\\/L)";

const NOISE_LINE =
  /\b(?:page\s+\d+|patient\s*(?:name|id)|age\s*[:/]|gender|sex\s*:|referred\s+by|sample\s+collected|reported\s+on|printed\s+on|registered\s+on|lab\s+no|uhid|mobile|phone|email|address|barcode|dr\.|m\.d\.|mbbs|pathologist|signature|end\s+of\s+report|interpretation|clinical\s+note|comment|method\s*:)\b/i;

const KNOWN_DEFAULTS = [
  { match: /\bhba1c\b/i, marker: "HbA1c", unit: "%", refLow: 4.0, refHigh: 5.6 },
  { match: /\bvitamin\s*d\b/i, marker: "Vitamin D (25-OH)", unit: "ng/mL", refLow: 30, refHigh: 100 },
  { match: /\bvitamin\s*b\s*12\b/i, marker: "Vitamin B12", unit: "pg/mL", refLow: 211, refHigh: 911 },
  { match: /\bldl\b/i, marker: "LDL Cholesterol", unit: "mg/dL", refLow: 0, refHigh: 100 },
  { match: /\bhdl\b/i, marker: "HDL Cholesterol", unit: "mg/dL", refLow: 40, refHigh: 100 },
  { match: /\btotal\s+cholesterol\b/i, marker: "Total Cholesterol", unit: "mg/dL", refLow: 0, refHigh: 200 },
  { match: /\btriglycerides?\b/i, marker: "Triglycerides", unit: "mg/dL", refLow: 0, refHigh: 150 },
  { match: /\btsh\b/i, marker: "TSH", unit: "mIU/L", refLow: 0.4, refHigh: 4.0 },
  { match: /\b(?:fasting\s+)?(?:blood\s+)?(?:sugar|glucose)\s*(?:\(?\s*fasting\s*\)?)?\b/i, marker: "Fasting Blood Glucose", unit: "mg/dL", refLow: 70, refHigh: 100 },
  { match: /\b(?:hemoglobin|haemoglobin|hb)\b/i, marker: "Hemoglobin", unit: "g/dL", refLow: 13.0, refHigh: 17.0 },
  { match: /\bcreatinine\b/i, marker: "Creatinine", unit: "mg/dL", refLow: 0.7, refHigh: 1.3 },
];

export function extractReportDate(text) {
  const iso = /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dmy = /\b(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|1[0-2])[/-](20\d{2})\b/.exec(text);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }

  const dMonY = /\b(0?[1-9]|[12]\d|3[01])[\s-](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+(20\d{2})\b/i.exec(text);
  if (dMonY) {
    const mm = MONTH_MAP[dMonY[2].slice(0, 3).toLowerCase()];
    return `${dMonY[3]}-${mm}-${dMonY[1].padStart(2, "0")}`;
  }

  return new Date().toISOString().slice(0, 10);
}

function cleanMarkerName(raw) {
  return raw
    .replace(/^[\s•*\-:;|]+/, "")
    .replace(/[\s:;|,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLineToMarker(line, reportDate, idx) {
  const trimmed = line.replace(/\t+/g, "  ").trim();
  if (trimmed.length < 5 || trimmed.length > 180) return null;
  if (NOISE_LINE.test(trimmed)) return null;

  // Pattern 1: Name  Value  Unit  Low - High
  const rangeRe = new RegExp(
    `^([A-Za-z][A-Za-z0-9().,/'%\\- ]{1,60}?)\\s+(?:[HL*↑↓]\\s+)?(\\d+(?:\\.\\d+)?)\\s*(${KNOWN_UNITS})?\\s*\\(?(\\d+(?:\\.\\d+)?)\\s*(?:-|–|—|to)\\s*(\\d+(?:\\.\\d+)?)\\)?`,
    "i"
  );
  const mRange = rangeRe.exec(trimmed);
  if (mRange) {
    const marker = cleanMarkerName(mRange[1]);
    const value = Number(mRange[2]);
    const refLow = Number(mRange[4]);
    const refHigh = Number(mRange[5]);
    if (
      marker.length >= 2 &&
      Number.isFinite(value) &&
      Number.isFinite(refLow) &&
      Number.isFinite(refHigh) &&
      refHigh >= refLow &&
      !/^\d+$/.test(marker)
    ) {
      return {
        id: `pdf-l-${idx}`,
        date: reportDate,
        marker,
        value,
        unit: (mRange[3] ?? "").trim(),
        refLow,
        refHigh,
        confidence: mRange[3] ? "high" : "medium",
        sourceLine: trimmed,
      };
    }
  }

  // Pattern 2: Name  Value  Unit  < High (or <= High)
  const upperRe = new RegExp(
    `^([A-Za-z][A-Za-z0-9().,/'%\\- ]{1,60}?)\\s+(?:[HL*↑↓]\\s+)?(\\d+(?:\\.\\d+)?)\\s*(${KNOWN_UNITS})?\\s*(?:<=|<|up\\s*to|less\\s+than)\\s*(\\d+(?:\\.\\d+)?)`,
    "i"
  );
  const mUpper = upperRe.exec(trimmed);
  if (mUpper) {
    const marker = cleanMarkerName(mUpper[1]);
    const value = Number(mUpper[2]);
    const refHigh = Number(mUpper[4]);
    if (marker.length >= 2 && Number.isFinite(value) && Number.isFinite(refHigh)) {
      return {
        id: `pdf-l-${idx}`,
        date: reportDate,
        marker,
        value,
        unit: (mUpper[3] ?? "").trim(),
        refLow: 0,
        refHigh,
        confidence: mUpper[3] ? "high" : "medium",
        sourceLine: trimmed,
      };
    }
  }

  // Pattern 3: Name  Value  Unit  > Low (or >= Low)
  const lowerRe = new RegExp(
    `^([A-Za-z][A-Za-z0-9().,/'%\\- ]{1,60}?)\\s+(?:[HL*↑↓]\\s+)?(\\d+(?:\\.\\d+)?)\\s*(${KNOWN_UNITS})?\\s*(?:>=|>|greater\\s+than)\\s*(\\d+(?:\\.\\d+)?)`,
    "i"
  );
  const mLower = lowerRe.exec(trimmed);
  if (mLower) {
    const marker = cleanMarkerName(mLower[1]);
    const value = Number(mLower[2]);
    const refLow = Number(mLower[4]);
    if (marker.length >= 2 && Number.isFinite(value) && Number.isFinite(refLow)) {
      return {
        id: `pdf-l-${idx}`,
        date: reportDate,
        marker,
        value,
        unit: (mLower[3] ?? "").trim(),
        refLow,
        refHigh: Math.max(refLow * 2, value * 1.5),
        confidence: "medium",
        sourceLine: trimmed,
      };
    }
  }

  // Pattern 4: Known common marker with a numeric reading but no inline ref range
  for (const def of KNOWN_DEFAULTS) {
    if (!def.match.test(trimmed)) continue;
    const valRe = new RegExp(`(?:[:\\s])(\\d+(?:\\.\\d+)?)\\s*(${KNOWN_UNITS})?`, "i");
    const mVal = valRe.exec(trimmed);
    if (mVal) {
      const value = Number(mVal[1]);
      if (Number.isFinite(value) && value >= 0 && value < 10_000) {
        return {
          id: `pdf-l-${idx}`,
          date: reportDate,
          marker: def.marker,
          value,
          unit: (mVal[2] ?? def.unit).trim(),
          refLow: def.refLow,
          refHigh: def.refHigh,
          confidence: "low",
          note: "Default ref range — verify against your report",
          sourceLine: trimmed,
        };
      }
    }
  }

  return null;
}

export function parseLabReportText(rawText, overrideDate = null) {
  const lines = String(rawText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const reportDate = overrideDate || extractReportDate(lines.join("\n"));
  const seen = new Set();
  const markers = [];

  for (let i = 0; i < lines.length; i++) {
    const parsed = parseLineToMarker(lines[i], reportDate, i + 1);
    if (!parsed) continue;
    const dedupKey = `${parsed.marker.toLowerCase()}:${parsed.value}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    markers.push(parsed);
  }

  return {
    reportDate,
    rawLineCount: lines.length,
    markers,
  };
}
