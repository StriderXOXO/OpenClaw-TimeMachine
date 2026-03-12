import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

type RevertPreview = {
  targetEntry: {
    id: string;
    description: string;
    created_at: number;
  };
  entriesToRevert: Array<{ id: string; description: string }>;
  filesToRestore: Array<{
    filePath: string;
    action: string;
    beforeExists: boolean;
  }>;
  potentialConflicts: Array<{
    filePath: string;
    reason: string;
  }>;
};

@customElement("revert-dialog")
export class RevertDialog extends LitElement {
  static override styles = css`
    :host { display: block; }
  `;

  @property() entryId = "";
  @state() private preview: RevertPreview | null = null;
  @state() private loading = true;
  @state() private reverting = false;
  @state() private error = "";
  @state() private conflictResolution: "backup" | "force" | "skip" = "backup";

  override connectedCallback() {
    super.connectedCallback();
    void this.loadPreview();
  }

  private async rpc(method: string, params: Record<string, unknown> = {}) {
    const res = await fetch("/api/rpc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return res.json();
  }

  private async loadPreview() {
    this.loading = true;
    try {
      const result = await this.rpc("timeMachine.preview", {
        targetId: this.entryId,
      });
      if (result.error) {
        this.error = result.error;
      } else {
        this.preview = result;
      }
    } catch (err) {
      this.error = "Failed to load preview";
    }
    this.loading = false;
  }

  private async handleConfirm() {
    this.reverting = true;
    this.error = "";
    try {
      const result = await this.rpc("timeMachine.revert", {
        targetId: this.entryId,
        conflictResolution: this.conflictResolution,
      });
      if (result.success) {
        this.dispatchEvent(
          new CustomEvent("confirmed", { bubbles: true, composed: true }),
        );
      } else {
        this.error = result.error ?? "Revert failed";
      }
    } catch {
      this.error = "Network error during revert";
    }
    this.reverting = false;
  }

  private close() {
    this.dispatchEvent(
      new CustomEvent("close", { bubbles: true, composed: true }),
    );
  }

  override render() {
    return html`
      <div class="tm-dialog-overlay" @click=${this.close}>
        <div class="tm-dialog" @click=${(e: Event) => e.stopPropagation()}>
          ${this.loading
            ? html`<div class="tm-loading">Preparing revert preview...</div>`
            : this.error && !this.preview
              ? this.renderError()
              : this.preview
                ? this.renderPreview()
                : nothing}
        </div>
      </div>
    `;
  }

  private renderError() {
    return html`
      <div class="tm-dialog__title">Error</div>
      <div class="tm-dialog__desc">${this.error}</div>
      <div class="tm-dialog__actions">
        <button class="tm-btn tm-btn--secondary" @click=${this.close}>Close</button>
      </div>
    `;
  }

  private renderPreview() {
    const p = this.preview!;
    const entryCount = p.entriesToRevert.length;
    const fileCount = p.filesToRestore.length;
    const hasConflicts = p.potentialConflicts.length > 0;

    return html`
      <div class="tm-dialog__icon">&#9200;</div>
      <div class="tm-dialog__title">Revert to Before This Action</div>
      <div class="tm-dialog__desc">
        This will undo <strong>${entryCount} action${entryCount !== 1 ? "s" : ""}</strong>
        and restore <strong>${fileCount} file${fileCount !== 1 ? "s" : ""}</strong>
        to their earlier state.
      </div>

      <!-- Actions to undo -->
      <div class="tm-dialog__list">
        ${p.entriesToRevert.slice(0, 10).map(
          (entry) => html`
            <div class="tm-dialog__item">
              <span>&#8635;</span>
              <span>${entry.description}</span>
            </div>
          `,
        )}
        ${p.entriesToRevert.length > 10
          ? html`
              <div class="tm-dialog__item" style="color: var(--tm-text-muted);">
                ...and ${p.entriesToRevert.length - 10} more
              </div>
            `
          : nothing}
      </div>

      <!-- Conflicts -->
      ${hasConflicts
        ? html`
            <div class="tm-dialog__summary">
              <strong>Conflicts detected:</strong>
              ${p.potentialConflicts.length} file${p.potentialConflicts.length !== 1 ? "s were" : " was"}
              modified after the AI touched ${p.potentialConflicts.length !== 1 ? "them" : "it"}.

              <div style="margin-top: 8px;">
                <label style="display: block; margin: 4px 0; cursor: pointer;">
                  <input
                    type="radio"
                    name="conflict"
                    value="backup"
                    ?checked=${this.conflictResolution === "backup"}
                    @change=${() => (this.conflictResolution = "backup")}
                  />
                  Backup current files, then restore (safest)
                </label>
                <label style="display: block; margin: 4px 0; cursor: pointer;">
                  <input
                    type="radio"
                    name="conflict"
                    value="force"
                    ?checked=${this.conflictResolution === "force"}
                    @change=${() => (this.conflictResolution = "force")}
                  />
                  Force restore (overwrite current)
                </label>
                <label style="display: block; margin: 4px 0; cursor: pointer;">
                  <input
                    type="radio"
                    name="conflict"
                    value="skip"
                    ?checked=${this.conflictResolution === "skip"}
                    @change=${() => (this.conflictResolution = "skip")}
                  />
                  Skip conflicting files
                </label>
              </div>
            </div>
          `
        : nothing}

      ${this.error
        ? html`
            <div
              style="color: var(--tm-accent-red); font-size: 13px; margin-bottom: 12px;"
            >
              ${this.error}
            </div>
          `
        : nothing}

      <div class="tm-dialog__actions">
        <button
          class="tm-btn tm-btn--secondary"
          @click=${this.close}
          ?disabled=${this.reverting}
        >
          Cancel
        </button>
        <button
          class="tm-btn tm-btn--danger"
          @click=${this.handleConfirm}
          ?disabled=${this.reverting}
        >
          ${this.reverting ? "Reverting..." : "Revert Now"}
        </button>
      </div>
    `;
  }
}
