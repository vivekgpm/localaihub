/**
 * Pure, dependency-free Markdown block & inline parser for AI responses.
 * Produces structured AST nodes rendered safely as React elements (never HTML
 * strings / `dangerouslySetInnerHTML`), preventing XSS from untrusted outputs.
 */

export type MdBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "blockquote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: Array<{ text: string; depth: number }> }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "code"; lang: string; text: string }
  | { type: "paragraph"; text: string };

export type MdInline =
  | { type: "text"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "code"; value: string }
  | { type: "citation"; value: string }
  | { type: "link"; label: string; url: string }
  | { type: "br" };

function isTableSeparator(line: string): boolean {
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = String(raw ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Pipe table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Bullet or numbered list
    const bulletMatch = /^(\s*)([*-]|\+)\s+(.*)$/.exec(line);
    const orderedMatch = /^(\s*)\d+[.)]\s+(.*)$/.exec(line);
    if (bulletMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: Array<{ text: string; depth: number }> = [];
      while (i < lines.length) {
        const cur = lines[i];
        const b = /^(\s*)([*-]|\+)\s+(.*)$/.exec(cur);
        const o = /^(\s*)\d+[.)]\s+(.*)$/.exec(cur);
        if (b && !ordered) {
          const depth = b[1].length >= 2 ? 1 : 0;
          items.push({ text: b[3].trim(), depth });
          i++;
        } else if (o && ordered) {
          const depth = o[1].length >= 2 ? 1 : 0;
          items.push({ text: o[2].trim(), depth });
          i++;
        } else if (b && ordered) {
          // Allow nested bullets inside numbered lists cleanly
          items.push({ text: b[3].trim(), depth: 1 });
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph (collapse consecutive plain text lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        nextTrim.startsWith("#") ||
        nextTrim.startsWith(">") ||
        nextTrim.startsWith("```") ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrim) ||
        /^(\s*)([*-]|\+)\s+/.test(next) ||
        /^(\s*)\d+[.)]\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(nextTrim);
      i++;
    }
    blocks.push({ type: "paragraph", text: paraLines.join(" ") });
  }

  return blocks;
}

const INLINE_PATTERN =
  /(<br\s*\/?>|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[A-Z]+_[A-Za-z0-9_-]+\]|\*[^*\n]+\*)/gi;

export function parseInlineTokens(text: string): MdInline[] {
  const tokens: MdInline[] = [];
  let cursor = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > cursor) {
      tokens.push({ type: "text", value: text.slice(cursor, match.index) });
    }
    const raw = match[0];
    if (/^<br\s*\/?>$/i.test(raw)) {
      tokens.push({ type: "br" });
    } else if (/^\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)$/i.test(raw)) {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i.exec(raw);
      if (m) {
        tokens.push({ type: "link", label: m[1].trim(), url: m[2].trim() });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[") && raw.endsWith("]")) {
      tokens.push({ type: "citation", value: raw });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    } else {
      tokens.push({ type: "text", value: raw });
    }
    cursor = match.index + raw.length;
  }

  if (cursor < text.length) {
    tokens.push({ type: "text", value: text.slice(cursor) });
  }
  return tokens;
}
