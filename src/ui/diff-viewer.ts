import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

type DiffFile = {
  filePath: string;
  before: string | null;
  after: string | null;
  isBinary: boolean;
};

type DiffLine = {
  type: "added" | "removed" | "context";
  lineOld?: number;
  lineNew?: number;
  content: string;
};

@customElement("diff-viewer")
export class DiffViewer extends LitElement {
  static override styles = css`
    :host { display: block; }
  `;

  @property() entryId = "";
  @state() private diffs: DiffFile[] = [];
  @state() private loading = true;

  override connectedCallback() {
    super.connectedCallback();
    void this.loadDiff();
  }

  private async rpc(method: string, params: Record<string, unknown> = {}) {
    const res = await fetch("/api/rpc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return res.json();
  }

  private async loadDiff() {
    this.loading = true;
    try {
      const result = await this.rpc("timeMachine.diff", { id: this.entryId });
      this.diffs = result.diffs ?? [];
    } catch (err) {
      console.error("[time-machine] Failed to load diff:", err);
    }
    this.loading = false;
  }

  private computeDiffLines(before: string | null, after: string | null): DiffLine[] {
    const beforeLines = before?.split("\n") ?? [];
    const afterLines = after?.split("\n") ?? [];
    const lines: DiffLine[] = [];

    // Simple line-by-line diff (not a true LCS, but good enough for display)
    const maxLen = Math.max(beforeLines.length, afterLines.length);
    let oldLine = 1;
    let newLine = 1;

    // Build a basic diff by finding common lines
    let bi = 0;
    let ai = 0;

    while (bi < beforeLines.length || ai < afterLines.length) {
      if (bi < beforeLines.length && ai < afterLines.length) {
        if (beforeLines[bi] === afterLines[ai]) {
          lines.push({
            type: "context",
            lineOld: oldLine++,
            lineNew: newLine++,
            content: beforeLines[bi],
          });
          bi++;
          ai++;
        } else {
          // Look ahead to find matching line
          let foundInAfter = -1;
          let foundInBefore = -1;

          for (let j = ai + 1; j < Math.min(ai + 10, afterLines.length); j++) {
            if (afterLines[j] === beforeLines[bi]) {
              foundInAfter = j;
              break;
            }
          }

          for (let j = bi + 1; j < Math.min(bi + 10, beforeLines.length); j++) {
            if (beforeLines[j] === afterLines[ai]) {
              foundInBefore = j;
              break;
            }
          }

          if (foundInAfter !== -1 && (foundInBefore === -1 || foundInAfter - ai <= foundInBefore - bi)) {
            // Lines were added
            while (ai < foundInAfter) {
              lines.push({
                type: "added",
                lineNew: newLine++,
                content: afterLines[ai],
              });
              ai++;
            }
          } else if (foundInBefore !== -1) {
            // Lines were removed
            while (bi < foundInBefore) {
              lines.push({
                type: "removed",
                lineOld: oldLine++,
                content: beforeLines[bi],
              });
              bi++;
            }
          } else {
            // Changed line
            lines.push({
              type: "removed",
              lineOld: oldLine++,
              content: beforeLines[bi],
            });
            lines.push({
              type: "added",
              lineNew: newLine++,
              content: afterLines[ai],
            });
            bi++;
            ai++;
          }
        }
      } else if (bi < beforeLines.length) {
        lines.push({
          type: "removed",
          lineOld: oldLine++,
          content: beforeLines[bi],
        });
        bi++;
      } else {
        lines.push({
          type: "added",
          lineNew: newLine++,
          content: afterLines[ai],
        });
        ai++;
      }
    }

    return lines;
  }

  private close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    return html`
      <div class="tm-dialog-overlay" @click=${this.close}>
        <div
          class="tm-dialog"
          style="max-width: 720px; width: 95%;"
          @click=${(e: Event) => e.stopPropagation()}
        >
          ${this.loading
            ? html`<div class="tm-loading">Loading diff...</div>`
            : this.diffs.length === 0
              ? html`<div class="tm-empty">No file changes</div>`
              : this.diffs.map((diff) => this.renderDiff(diff))}

          <div style="text-align: right; margin-top: 16px;">
            <button class="tm-btn tm-btn--secondary" @click=${this.close}>
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderDiff(diff: DiffFile) {
    if (diff.isBinary) {
      return html`
        <div class="tm-diff">
          <div class="tm-diff__header">
            <span>${diff.filePath}</span>
            <span style="color: var(--tm-text-muted);">Binary file</span>
          </div>
        </div>
      `;
    }

    const lines = this.computeDiffLines(diff.before, diff.after);
    const added = lines.filter((l) => l.type === "added").length;
    const removed = lines.filter((l) => l.type === "removed").length;

    return html`
      <div class="tm-diff">
        <div class="tm-diff__header">
          <span>${diff.filePath}</span>
          <div class="tm-diff__changes">
            ${added > 0 ? html`<span class="tm-diff__added">+${added}</span>` : nothing}
            ${removed > 0 ? html`<span class="tm-diff__removed">-${removed}</span>` : nothing}
          </div>
        </div>
        <div class="tm-diff__body">
          ${lines.map(
            (line) => html`
              <div class="tm-diff__line tm-diff__line--${line.type}">
                <span class="tm-diff__gutter">
                  ${line.type === "removed"
                    ? line.lineOld ?? ""
                    : line.type === "added"
                      ? line.lineNew ?? ""
                      : line.lineOld ?? ""}
                </span>
                <span class="tm-diff__content">${line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}${line.content}</span>
              </div>
            `,
          )}
        </div>
      </div>
    `;
  }
}
