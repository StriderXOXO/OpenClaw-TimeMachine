import { LitElement, html, css, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./timeline-card.js";
import "./diff-viewer.js";
import "./revert-dialog.js";

type TimelineEntry = {
  id: string;
  created_at: number;
  agent_id?: string;
  session_key?: string;
  tool_name: string;
  tool_params?: string;
  tool_result_summary?: string;
  duration_ms?: number;
  description: string;
  category: string;
  status: string;
  reverted_at?: number;
};

type Stats = {
  totalEntries: number;
  totalSnapshots: number;
  oldestEntry?: number;
  newestEntry?: number;
};

type DayGroup = {
  label: string;
  entries: TimelineEntry[];
};

@customElement("time-machine-view")
export class TimeMachineView extends LitElement {
  static override styles = css`
    :host { display: block; }
  `;

  @state() private entries: TimelineEntry[] = [];
  @state() private stats: Stats | null = null;
  @state() private loading = true;
  @state() private searchQuery = "";
  @state() private categoryFilter = "";
  @state() private showDiff: { entryId: string } | null = null;
  @state() private showRevert: { entryId: string } | null = null;
  @state() private total = 0;
  @state() private offset = 0;
  private limit = 50;

  override connectedCallback() {
    super.connectedCallback();
    void this.loadData();
  }

  private async rpc(method: string, params: Record<string, unknown> = {}) {
    // Use the gateway WebSocket RPC or fall back to fetch
    const res = await fetch("/api/rpc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return res.json();
  }

  private async loadData() {
    this.loading = true;
    try {
      const [listResult, statsResult] = await Promise.all([
        this.rpc("timeMachine.list", {
          limit: this.limit,
          offset: this.offset,
          category: this.categoryFilter || undefined,
        }),
        this.rpc("timeMachine.stats"),
      ]);

      this.entries = listResult.entries ?? [];
      this.total = listResult.total ?? 0;
      this.stats = statsResult;
    } catch (err) {
      console.error("[time-machine] Failed to load data:", err);
    }
    this.loading = false;
  }

  private groupByDay(entries: TimelineEntry[]): DayGroup[] {
    const groups = new Map<string, TimelineEntry[]>();
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    for (const entry of entries) {
      const date = new Date(entry.created_at);
      let label: string;

      if (date.toDateString() === today.toDateString()) {
        label = "Today";
      } else if (date.toDateString() === yesterday.toDateString()) {
        label = "Yesterday";
      } else {
        label = date.toLocaleDateString("en-US", {
          weekday: "long",
          month: "short",
          day: "numeric",
        });
      }

      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(entry);
    }

    return Array.from(groups.entries()).map(([label, entries]) => ({
      label,
      entries,
    }));
  }

  private get filteredEntries(): TimelineEntry[] {
    if (!this.searchQuery) return this.entries;
    const q = this.searchQuery.toLowerCase();
    return this.entries.filter(
      (e) =>
        e.description.toLowerCase().includes(q) ||
        e.tool_name.toLowerCase().includes(q),
    );
  }

  private handleSearch(e: Event) {
    this.searchQuery = (e.target as HTMLInputElement).value;
  }

  private handleFilter(category: string) {
    this.categoryFilter = this.categoryFilter === category ? "" : category;
    this.offset = 0;
    void this.loadData();
  }

  private handleViewDiff(e: CustomEvent) {
    this.showDiff = { entryId: e.detail.entryId };
  }

  private handleRevert(e: CustomEvent) {
    this.showRevert = { entryId: e.detail.entryId };
  }

  private handleRevertConfirmed() {
    this.showRevert = null;
    void this.loadData();
  }

  private handleLoadMore() {
    this.offset += this.limit;
    void this.loadData();
  }

  override render() {
    if (this.loading && this.entries.length === 0) {
      return html`<div class="tm-app"><div class="tm-loading">Loading timeline...</div></div>`;
    }

    const days = this.groupByDay(this.filteredEntries);
    const categories = [
      { id: "file_edit", label: "Edits" },
      { id: "file_create", label: "Creates" },
      { id: "file_delete", label: "Deletes" },
      { id: "command", label: "Commands" },
      { id: "message", label: "Messages" },
      { id: "browser", label: "Browser" },
    ];

    return html`
      <div class="tm-app">
        <!-- Header -->
        <div class="tm-header">
          <div class="tm-header__title">
            <span>&#128336;</span> Time Machine
          </div>
          <div class="tm-header__controls">
            <button class="tm-btn tm-btn--secondary" @click=${() => this.loadData()}>
              Refresh
            </button>
          </div>
        </div>

        <!-- Stats -->
        ${this.stats
          ? html`
              <div class="tm-stats">
                <div class="tm-stat">
                  <div class="tm-stat__label">Total Actions</div>
                  <div class="tm-stat__value">${this.stats.totalEntries}</div>
                </div>
                <div class="tm-stat">
                  <div class="tm-stat__label">Snapshots</div>
                  <div class="tm-stat__value">${this.stats.totalSnapshots}</div>
                </div>
                ${this.stats.newestEntry
                  ? html`
                      <div class="tm-stat">
                        <div class="tm-stat__label">Latest</div>
                        <div class="tm-stat__value">
                          ${new Date(this.stats.newestEntry).toLocaleTimeString()}
                        </div>
                      </div>
                    `
                  : nothing}
              </div>
            `
          : nothing}

        <!-- Toolbar -->
        <div class="tm-toolbar">
          <input
            class="tm-search"
            type="text"
            placeholder="Search actions..."
            .value=${this.searchQuery}
            @input=${this.handleSearch}
          />
          ${categories.map(
            (cat) => html`
              <button
                class="tm-filter ${this.categoryFilter === cat.id
                  ? "tm-filter--active"
                  : ""}"
                @click=${() => this.handleFilter(cat.id)}
              >
                ${cat.label}
              </button>
            `,
          )}
        </div>

        <!-- Timeline -->
        ${days.length === 0
          ? html`
              <div class="tm-empty">
                <div class="tm-empty__icon">&#128368;</div>
                <div class="tm-empty__text">No actions recorded yet</div>
              </div>
            `
          : days.map(
              (day) => html`
                <div class="tm-day">
                  <div class="tm-day__label">${day.label}</div>
                  <div class="tm-timeline">
                    <div class="tm-timeline__cards">
                      ${day.entries.map(
                        (entry) => html`
                          <timeline-card
                            .entry=${entry}
                            @view-diff=${this.handleViewDiff}
                            @revert=${this.handleRevert}
                          ></timeline-card>
                        `,
                      )}
                    </div>
                    <div class="tm-timeline__scrubber">
                      <div class="tm-timeline__dot tm-timeline__dot--now"></div>
                      <div class="tm-timeline__line"></div>
                      ${day.entries.map(
                        () => html`
                          <div class="tm-timeline__dot"></div>
                          <div class="tm-timeline__line"></div>
                        `,
                      )}
                    </div>
                  </div>
                </div>
              `,
            )}

        <!-- Load more -->
        ${this.total > this.offset + this.limit
          ? html`
              <div style="text-align:center; margin-top: 24px;">
                <button class="tm-btn tm-btn--secondary" @click=${this.handleLoadMore}>
                  Load More
                </button>
              </div>
            `
          : nothing}

        <!-- Diff Viewer Dialog -->
        ${this.showDiff
          ? html`
              <diff-viewer
                .entryId=${this.showDiff.entryId}
                @close=${() => (this.showDiff = null)}
              ></diff-viewer>
            `
          : nothing}

        <!-- Revert Dialog -->
        ${this.showRevert
          ? html`
              <revert-dialog
                .entryId=${this.showRevert.entryId}
                @close=${() => (this.showRevert = null)}
                @confirmed=${this.handleRevertConfirmed}
              ></revert-dialog>
            `
          : nothing}
      </div>
    `;
  }
}
