import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";

type TimelineEntry = {
  id: string;
  created_at: number;
  description: string;
  category: string;
  status: string;
  duration_ms?: number;
  tool_result_summary?: string;
};

const CATEGORY_ICONS: Record<string, string> = {
  file_edit: "&#9998;",
  file_create: "&#128196;",
  file_delete: "&#128465;",
  command: "&#128187;",
  message: "&#128172;",
  browser: "&#127760;",
  other: "&#9679;",
};

const CATEGORY_CLASSES: Record<string, string> = {
  file_edit: "edit",
  file_create: "create",
  file_delete: "delete",
  command: "command",
  message: "message",
  browser: "browser",
  other: "other",
};

@customElement("timeline-card")
export class TimelineCard extends LitElement {
  static override styles = css`
    :host { display: block; }
  `;

  @property({ type: Object }) entry!: TimelineEntry;

  private formatTime(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  private formatDuration(ms?: number): string {
    if (!ms) return "";
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  }

  private handleViewDiff() {
    this.dispatchEvent(
      new CustomEvent("view-diff", {
        detail: { entryId: this.entry.id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleRevert() {
    this.dispatchEvent(
      new CustomEvent("revert", {
        detail: { entryId: this.entry.id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  override render() {
    const e = this.entry;
    const iconClass = CATEGORY_CLASSES[e.category] ?? "other";
    const icon = CATEGORY_ICONS[e.category] ?? "&#9679;";
    const isReverted = e.status === "reverted";
    const isFailed = e.status === "failed";
    const duration = this.formatDuration(e.duration_ms);

    return html`
      <div class="tm-card ${isReverted ? "tm-card--reverted" : ""}">
        <div class="tm-card__header">
          <div class="tm-card__icon tm-card__icon--${iconClass}">
            <span .innerHTML=${icon}></span>
          </div>
          <div class="tm-card__title">${e.description}</div>
          <div class="tm-card__time">${this.formatTime(e.created_at)}</div>
        </div>

        <div class="tm-card__meta">
          ${duration ? html`<span>${duration}</span>` : ""}
          ${isFailed
            ? html`<span class="tm-badge tm-badge--failed">Failed</span>`
            : ""}
          ${isReverted
            ? html`<span class="tm-badge tm-badge--reverted">Reverted</span>`
            : ""}
          ${e.tool_result_summary
            ? html`<span>${e.tool_result_summary.slice(0, 100)}</span>`
            : ""}
        </div>

        <div class="tm-card__actions">
          ${this.canShowDiff(e.category)
            ? html`
                <button class="tm-btn tm-btn--secondary" @click=${this.handleViewDiff}>
                  View Diff
                </button>
              `
            : ""}
          ${!isReverted
            ? html`
                <button class="tm-btn tm-btn--revert" @click=${this.handleRevert}>
                  &#9194; Revert to Before
                </button>
              `
            : ""}
        </div>
      </div>
    `;
  }

  private canShowDiff(category: string): boolean {
    return ["file_edit", "file_create", "file_delete"].includes(category);
  }
}
