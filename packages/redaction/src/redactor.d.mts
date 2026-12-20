export interface PiiSpan {
  start: number;
  end: number;
  kind: "PAN" | "AADHAAR" | "CARD" | "ACCT" | "IFSC" | "UPI" | "EMAIL" | "PHONE";
  value: string;
}

export interface RedactionSession {
  valueToToken: Map<string, string>;
  tokenToValue: Map<string, string>;
  counters: Map<string, number>;
}

export interface RedactTextResult {
  redacted: string;
  counts: Record<string, number>;
  totalRedactions: number;
  session: RedactionSession;
}

export interface ChatMessageLike {
  role: string;
  content: string;
}

export function passesLuhn(raw: string): boolean;
export function createRedactionSession(): RedactionSession;
export function detectPiiSpans(text: string): PiiSpan[];
export function redactText(text: string, session?: RedactionSession): RedactTextResult;
export function redactMessages(
  messages: ChatMessageLike[],
  session?: RedactionSession
): {
  messages: ChatMessageLike[];
  counts: Record<string, number>;
  totalRedactions: number;
  session: RedactionSession;
};
export function rehydrateText(text: string, session?: RedactionSession): string;
