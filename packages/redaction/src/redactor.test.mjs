import { describe, expect, it } from "vitest";
import {
  createRedactionSession,
  passesLuhn,
  redactText,
  rehydrateText,
} from "./redactor.mjs";

const SYNTHETIC_CORPUS = [
  { kind: "PAN", value: "ABCDE1234F", text: "Applicant PAN: ABCDE1234F" },
  { kind: "PAN", value: "ZZZZZ9999Z", text: "Second PAN ZZZZZ9999Z on file." },
  { kind: "AADHAAR", value: "2345 6789 0123", text: "Aadhaar 2345 6789 0123 linked" },
  { kind: "AADHAAR", value: "987654321012", text: "UID:987654321012" },
  { kind: "CARD", value: "4111 1111 1111 1111", text: "Paid with card 4111 1111 1111 1111." },
  { kind: "CARD", value: "4242-4242-4242-4242", text: "Fallback 4242-4242-4242-4242" },
  { kind: "ACCT", value: "00123456789012", text: "Debited A/c 00123456789012 today." },
  { kind: "ACCT", value: "50100123456789", text: "Account number: 50100123456789" },
  { kind: "IFSC", value: "HDFC0001234", text: "Branch IFSC HDFC0001234" },
  { kind: "IFSC", value: "SBIN0004321", text: "IFSC: SBIN0004321" },
  { kind: "UPI", value: "demo@okhdfcbank", text: "Paid to demo@okhdfcbank." },
  { kind: "UPI", value: "9876543210@ybl", text: "UPI ref 9876543210@ybl" },
  { kind: "EMAIL", value: "test@example.com", text: "Statement emailed to test@example.com." },
  { kind: "EMAIL", value: "rahul.demo+bank@example.in", text: "Cc rahul.demo+bank@example.in" },
  { kind: "PHONE", value: "+91 98765 43210", text: "Call +91 98765 43210 for OTP." },
  { kind: "PHONE", value: "9876543210", text: "Mobile: 9876543210" },
];

describe("Indian PII redaction & re-hydration", () => {
  it("validates Luhn check accurately", () => {
    expect(passesLuhn("4111111111111111")).toBe(true);
    expect(passesLuhn("4242 4242 4242 4242")).toBe(true);
    expect(passesLuhn("4111111111111112")).toBe(false);
    expect(passesLuhn("123456")).toBe(false);
  });

  it("achieves 100% recall on structured synthetic Indian PII corpus", () => {
    let detected = 0;
    for (const sample of SYNTHETIC_CORPUS) {
      const res = redactText(sample.text);
      expect(res.redacted, `missed ${sample.kind}: ${sample.value}`).not.toContain(sample.value);
      expect(res.counts[sample.kind]).toBeGreaterThanOrEqual(1);
      expect(rehydrateText(res.redacted, res.session)).toBe(sample.text);
      detected++;
    }
    expect(detected / SYNTHETIC_CORPUS.length).toBe(1);
  });

  it("keeps amounts and dates untouched by default (§7.4)", () => {
    const line = "On 2026-12-19 (19/12/2026), paid ₹12,500.00 and Rs 1,25,000.50 to groceries.";
    const res = redactText(line);
    expect(res.redacted).toBe(line);
    expect(res.totalRedactions).toBe(0);
  });

  it("uses stable per-session tokens and resolves UPI/email overlaps cleanly", () => {
    const session = createRedactionSession();
    const input =
      "PAN ABCDE1234F matched PAN ABCDE1234F, alt ZZZZZ9999Z; UPI 9876543210@okaxis and email demo@example.com.";
    const res = redactText(input, session);

    expect(res.redacted).toBe(
      "PAN [PAN_1] matched PAN [PAN_1], alt [PAN_2]; UPI [UPI_1] and email [EMAIL_1]."
    );
    expect(rehydrateText("Your [PAN_1] and [UPI_1] were verified.", session)).toBe(
      "Your ABCDE1234F and 9876543210@okaxis were verified."
    );
  });
});
