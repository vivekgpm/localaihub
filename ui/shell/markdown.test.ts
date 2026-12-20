import { describe, expect, it } from "vitest";
import { parseInlineTokens, parseMarkdownBlocks } from "./markdown";

describe("AI response Markdown parser", () => {
  it("parses callouts, headings, rules, nested lists, and tables", () => {
    const sample = [
      "> **Note:** Prices are **NOT** fetched live.",
      "",
      "---",
      "",
      "### **Trip Overview: Hyderabad to Delhi**",
      "* **Morning (9:00 AM – 1:00 PM):**",
      "  * Visit **Jama Masjid**.",
      "",
      "#### **Day 1: Heritage**",
      "| Item | Cost |",
      "| --- | --- |",
      "| Stay | ₹12,000 |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks.map((b) => b.type)).toEqual([
      "blockquote",
      "hr",
      "heading",
      "list",
      "heading",
      "table",
    ]);

    const list = blocks[3];
    if (list.type === "list") {
      expect(list.items).toHaveLength(2);
      expect(list.items[0].depth).toBe(0);
      expect(list.items[1].depth).toBe(1);
    }

    const table = blocks[5];
    if (table.type === "table") {
      expect(table.headers).toEqual(["Item", "Cost"]);
      expect(table.rows).toEqual([["Stay", "₹12,000"]]);
    }
  });

  it("extracts bold, inline code, and citation chips accurately", () => {
    const tokens = parseInlineTokens(
      "Spent **₹36,767.00** [SUM_SPEND] on `groceries` [CAT_GROCERIES]."
    );
    expect(tokens.some((t) => t.type === "bold" && t.value === "₹36,767.00")).toBe(true);
    expect(tokens.some((t) => t.type === "citation" && t.value === "[SUM_SPEND]")).toBe(true);
    expect(tokens.some((t) => t.type === "code" && t.value === "groceries")).toBe(true);
    expect(tokens.some((t) => t.type === "citation" && t.value === "[CAT_GROCERIES]")).toBe(true);
  });

  it("renders inline <br> and <br/> tags as safe break tokens", () => {
    const tokens = parseInlineTokens("Moong-Dal Cheela <br>*(Moong dal, besan)*<br/>Serve warm");
    expect(tokens.filter((t) => t.type === "br")).toHaveLength(2);
    expect(tokens.some((t) => t.type === "italic" && t.value === "(Moong dal, besan)")).toBe(true);
  });

  it("parses safe https Markdown links and ignores javascript: links", () => {
    const ok = parseInlineTokens(
      "Try [Watch on YouTube](https://www.youtube.com/results?search_query=moong+dal+cheela)"
    );
    expect(
      ok.some(
        (t) =>
          t.type === "link" &&
          t.label === "Watch on YouTube" &&
          t.url.startsWith("https://www.youtube.com/")
      )
    ).toBe(true);

    const unsafe = parseInlineTokens("[Bad](javascript:alert(1))");
    expect(unsafe.some((t) => t.type === "link")).toBe(false);
  });
});
