import { useMemo, useState, type ReactNode } from "react";
import { hubInvoke } from "./api";
import { useActiveModuleId } from "./feedbackContext";
import { parseInlineTokens, parseMarkdownBlocks } from "./markdown";

const FEEDBACK_REASONS = [
  "uncited numbers",
  "raw HTML tags",
  "hallucinated link",
  "missed diet",
  "too verbose",
  "generic advice",
];

function isYouTubeUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com" || host === "youtu.be";
  } catch {
    return false;
  }
}

function renderInline(text: string): ReactNode[] {
  return parseInlineTokens(text).map((tok, i) => {
    switch (tok.type) {
      case "bold":
        return <strong key={i}>{tok.value}</strong>;
      case "italic":
        return <em key={i}>{tok.value}</em>;
      case "code":
        return (
          <code key={i} className="ai-md-code">
            {tok.value}
          </code>
        );
      case "citation":
        return (
          <span key={i} className="ai-md-cite">
            {tok.value}
          </span>
        );
      case "link": {
        const yt = isYouTubeUrl(tok.url);
        return (
          <a
            key={i}
            href={tok.url}
            target="_blank"
            rel="noopener noreferrer"
            className={yt ? "ai-md-link youtube" : "ai-md-link"}
          >
            {yt ? `▶ ${tok.label}` : tok.label}
          </a>
        );
      }
      case "br":
        return <br key={i} />;
      default:
        return <span key={i}>{tok.value}</span>;
    }
  });
}

function tierChipClass(meta: string): string {
  if (meta.includes("Fully offline")) return "studio-chip studio-chip-emerald";
  if (meta.includes("Minimized exposure")) return "studio-chip studio-chip-cobalt";
  if (meta.includes("Provider sees your data")) return "studio-chip studio-chip-error";
  return "studio-chip studio-chip-cobalt";
}

function cleanHeadingText(text: string): string {
  // Strip redundant bold wrappers models often emit like "### **Trip Overview**"
  return text.replace(/^\*\*(.*)\*\*$/, "$1").trim();
}

/**
 * Polished Option C card for AI responses across all 6 Hub modules.
 * Safely renders Markdown (callouts, day/section headers, nested lists,
 * tables, inline code, and citation chips) without `dangerouslySetInnerHTML`.
 */
export function AiResponseCard({
  title,
  meta,
  content,
  defaultCollapsed = false,
  moduleId,
  agent = "assistant",
}: {
  title?: string;
  meta: string;
  content: string;
  defaultCollapsed?: boolean;
  moduleId?: string;
  agent?: string;
}) {
  const activeModule = useActiveModuleId();
  const targetModule = moduleId ?? activeModule;
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [feedbackState, setFeedbackState] = useState<"idle" | "picking_reason" | "saved_up" | "saved_down">("idle");
  const [feedbackNote, setFeedbackNote] = useState<string | null>(null);

  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  async function submitFeedback(rating: "up" | "down", reason = "") {
    try {
      const res = await hubInvoke<{ proposed_lesson?: { created: boolean } | null }>(
        "learning_record_feedback",
        { moduleId: targetModule, agent, rating, reason }
      );
      setFeedbackState(rating === "up" ? "saved_up" : "saved_down");
      if (rating === "down" && res.proposed_lesson?.created) {
        setFeedbackNote("Lesson proposed in Eval & Learning (review to approve).");
      } else if (rating === "up") {
        setFeedbackNote("Thanks! Recorded locally.");
      } else {
        setFeedbackNote("Feedback saved locally.");
      }
    } catch {
      setFeedbackNote("Could not save feedback right now.");
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article className="ai-card">
      <header className="ai-card-header">
        <div className="ai-card-meta">
          {title && <strong className="ai-card-title">{title}</strong>}
          <span className={tierChipClass(meta)}>{meta}</span>
        </div>
        <div className="ai-card-actions">
          <button type="button" onClick={() => void handleCopy()} className="ai-card-btn">
            {copied ? "Copied!" : "Copy"}
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="ai-card-btn"
          >
            {collapsed ? "Expand" : "Collapse"}
          </button>
        </div>
      </header>

      {!collapsed && (
        <div className="ai-md-body">
          {blocks.map((block, idx) => {
            switch (block.type) {
              case "hr":
                return <hr key={idx} className="ai-md-hr" />;

              case "heading": {
                const headingText = cleanHeadingText(block.text);
                const isDayHeading = /^day\s*\d+/i.test(headingText);
                const cls = isDayHeading
                  ? "ai-md-day"
                  : block.level <= 3
                    ? "ai-md-h3"
                    : "ai-md-h4";
                return (
                  <div key={idx} className={cls}>
                    {renderInline(headingText)}
                  </div>
                );
              }

              case "blockquote":
                return (
                  <aside key={idx} className="ai-md-callout">
                    {block.lines.map((line, li) => (
                      <div key={li}>{renderInline(line)}</div>
                    ))}
                  </aside>
                );

              case "code":
                return (
                  <pre key={idx} className="ai-md-pre">
                    {block.text}
                  </pre>
                );

              case "table":
                return (
                  <div key={idx} className="ai-md-table-wrap">
                    <table className="ai-md-table">
                      <thead>
                        <tr>
                          {block.headers.map((h, hi) => (
                            <th key={hi}>{renderInline(h)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {block.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td key={ci}>{renderInline(cell)}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );

              case "list": {
                const ListTag = block.ordered ? "ol" : "ul";
                return (
                  <ListTag
                    key={idx}
                    className={block.ordered ? "ai-md-list ordered" : "ai-md-list"}
                  >
                    {block.items.map((item, li) => {
                      const isTimeSlot = /^\*\*(Morning|Afternoon|Evening|Lunch|Dinner|Breakfast|Snack)/i.test(
                        item.text
                      );
                      return (
                        <li
                          key={li}
                          className={[
                            item.depth > 0 ? "ai-md-subitem" : "",
                            isTimeSlot ? "ai-md-slot" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          {renderInline(item.text)}
                        </li>
                      );
                    })}
                  </ListTag>
                );
              }

              default:
                return (
                  <p key={idx} className="ai-md-p">
                    {renderInline(block.text)}
                  </p>
                );
            }
          })}
        </div>
      )}

      {/* Local Self-Learning Feedback Footer */}
      {!collapsed && (
        <footer
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 16px",
            borderTop: "1.5px solid var(--pop-surface-variant)",
            background: "var(--pop-surface-low)",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span style={{ color: "var(--pop-muted)", fontWeight: 600 }}>Helpful?</span>
            <button
              type="button"
              className="ai-card-btn"
              disabled={feedbackState === "saved_up" || feedbackState === "saved_down"}
              onClick={() => void submitFeedback("up")}
            >
              👍 Yes
            </button>
            <button
              type="button"
              className="ai-card-btn"
              disabled={feedbackState === "saved_up" || feedbackState === "saved_down"}
              onClick={() => setFeedbackState("picking_reason")}
            >
              👎 Needs work
            </button>
            {feedbackState === "picking_reason" &&
              FEEDBACK_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="ai-card-btn"
                  onClick={() => void submitFeedback("down", r)}
                >
                  {r}
                </button>
              ))}
          </div>
          {feedbackNote && (
            <span className="studio-chip studio-chip-emerald">{feedbackNote}</span>
          )}
        </footer>
      )}
    </article>
  );
}
