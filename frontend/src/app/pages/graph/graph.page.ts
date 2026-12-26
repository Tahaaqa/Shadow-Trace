import { CommonModule } from "@angular/common";
import { HttpErrorResponse } from "@angular/common/http";
import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
  ChangeDetectionStrategy
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import type { Core, ElementDefinition } from "cytoscape";

type CytoscapeFactory = typeof import("cytoscape");
import { Subscription } from "rxjs";
import { GraphService } from "../../core/graph/graph.service";
import { EntityDetail, GraphEdge, GraphNode } from "../../core/graph/graph.model";
import { applyFilters, groupElements, groupLeaves, mergeGraph, pluralType, safeExternalUrl, toCytoscapeElements } from "../../core/graph/graph.utils";
import { ThemeService } from "../../core/theme/theme.service";
import { IconComponent, iconDataUri } from "../../shared/icon/icon.component";
import { IconName } from "../../shared/icon/icons";

/** Icon per entity type (Lucide); anything else gets a neutral dashed circle. */
export const NODE_TYPE_ICONS: Readonly<Record<string, IconName>> = {
  email: "mail",
  username: "at-sign",
  domain: "globe",
  ip: "server",
  profile: "user",
  breach: "shield-x",
};
const KNOWN_NODE_TYPES = Object.keys(NODE_TYPE_ICONS);

const prefersReducedMotion = (): boolean => {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

interface EntityPanelView {
  entity: EntityDetail["entity"];
  findings: Array<EntityDetail["findings"][number] & { safeSourceUrl: string | null }>;
  connections: Array<
    EntityDetail["connections"][number] & {
      evidence: Array<EntityDetail["connections"][number]["evidence"][number] & { safeSourceUrl: string | null }>;
    }
  >;
}

@Component({
  selector: "app-graph-page",
  standalone: true,
  imports: [CommonModule, RouterLink, IconComponent],
  template: `
    <header class="page-head">
      <div>
        <span class="eyebrow">Evidence board</span>
        <h1>Investigation graph</h1>
        <p class="muted">Click a node to inspect evidence. Hover to highlight its neighbors. Use Expand to load neighbors one hop at a time.</p>
      </div>
      <nav class="actions" aria-label="Investigation pages">
        <a [routerLink]="['/timeline', investigationIdParam()]" [hidden]="!investigationIdParam()"><app-icon name="clock" [size]="16" /> Timeline</a>
        <a [routerLink]="['/report', investigationIdParam()]" [hidden]="!investigationIdParam()"><app-icon name="file-text" [size]="16" /> Report</a>
        <a routerLink="/investigation">Back to investigations</a>
      </nav>
    </header>

    <div class="layout">
      <div class="graph-col">
        <div class="controls card">
          <label class="conf">Minimum confidence: <strong>{{ minConfidence().toFixed(2) }}</strong>
            <input type="range" min="0" max="1" step="0.05" [value]="minConfidence()" (input)="onConfidenceChange($event)" />
          </label>
          <div class="types">
            <span class="muted">Node types:</span>
            @for (t of nodeTypes(); track t) {
              <label class="type-toggle">
                <input type="checkbox" [checked]="enabledTypes().has(t)" (change)="toggleType(t, $event)" />
                <app-icon [name]="iconFor(t)" [size]="16" [style.color]="'var(--node-' + typeToken(t) + ')'" />
                <span>{{ t }}</span>
              </label>
            }
          </div>
          @if (groupList().length > 0 || expandedGroups().size > 0) {
            <div class="groups" role="group" aria-label="Grouped nodes">
              <span class="muted">Grouped:</span>
              @for (g of groupList(); track g.id) {
                <button type="button" class="group-btn" (click)="openGroup(g.id, g.parentId)">
                  <app-icon [name]="iconFor(g.type)" [size]="14" /> Show {{ g.label }}
                </button>
              }
              @if (expandedGroups().size > 0) {
                <button type="button" class="group-btn regroup" (click)="collapseGroups()">Regroup all</button>
              }
            </div>
          }
        </div>

        <details class="legend card" open>
          <summary><app-icon name="chevron-down" [size]="16" class="chev" /> Legend</summary>
          <ul class="legend-list" aria-label="Legend">
            @for (t of legendTypes; track t) {
              <li class="legend-item"><app-icon [name]="iconFor(t)" [size]="16" [style.color]="'var(--node-' + t + ')'" /> {{ t }}</li>
            }
            <li class="legend-item"><span class="swatch warning" aria-hidden="true"></span> warning border / ⚠</li>
            <li class="legend-item"><span class="dashed" aria-hidden="true"></span> low-confidence edge (&lt;0.6)</li>
            <li class="legend-item"><span class="ring" aria-hidden="true"></span> selected node</li>
            <li class="legend-item"><span class="stack" aria-hidden="true"></span> group: many similar items, click to open</li>
          </ul>
        </details>

        <div [hidden]="!truncated()" class="notice" role="note">Graph is truncated by the API (200-node cap). Some neighbors may be hidden.</div>
        <div [hidden]="!limitMessage()" class="notice" role="note">{{ limitMessage() }}</div>

        <div class="cy-wrap">
          <div
            #cyContainer
            class="cy-container"
            aria-label="Investigation graph"
            [attr.data-node-count]="nodes().length"
            [attr.data-edge-count]="edges().length"
          ></div>

          <div class="overlay" [hidden]="!(loading() || (!cyReady() && !error()))" role="status" aria-live="polite">
            <div class="overlay-card"><span class="skeleton sk-dot" aria-hidden="true"></span> Loading graph...</div>
          </div>
          <div class="overlay" [hidden]="!error()">
            <div class="overlay-card error-block">
              <p class="error" role="alert">{{ error() }}</p>
              <div class="actions">
                <button type="button" (click)="retry()">Retry</button>
                <a [hidden]="!notFound()" routerLink="/investigation">Back to investigations</a>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside class="panel card pinned">
        <span class="eyebrow">Exhibit</span>
        <h2>Node details</h2>
        <p class="muted" [hidden]="selectedNodeId()">Select a node to view details.</p>

        <div [hidden]="!panelLoading()" class="muted" role="status">Loading entity...</div>
        <div [hidden]="!panelError()" class="error">{{ panelError() }}</div>

        <div [hidden]="!selectedPanel()">
          @if (selectedPanel(); as panel) {
            <div class="panel-header">
              <div>
                <div class="muted type-line"><app-icon [name]="iconFor(panel.entity.type)" [size]="16" /> {{ panel.entity.type }}</div>
                <div class="value">{{ panel.entity.value }}</div>
              </div>
              <button
                type="button"
                (click)="expandSelected()"
                [disabled]="!canExpandSelected()"
              >Expand</button>
            </div>
            <div class="meta">
              <div>Confidence: {{ panel.entity.confidence }}</div>
              <div>First seen: {{ panel.entity.firstSeenAt | date:'medium' }}</div>
              <div>Last seen: {{ panel.entity.lastSeenAt | date:'medium' }}</div>
            </div>
            <h3>Findings</h3>
            @if (panel.findings.length === 0) {
              <p class="muted">No findings.</p>
            }
            <ul class="list">
              @for (f of panel.findings; track f) {
                <li>
                  <div class="item-title">{{ f.title }}</div>
                  <div class="muted small"><span class="chip sev-{{ f.severity }}">{{ f.severity }}</span> {{ f.category }} / {{ f.source }} / conf {{ f.confidence }}</div>
                  @if (f.safeSourceUrl) {
                    <a [href]="f.safeSourceUrl" target="_blank" rel="noopener noreferrer">Source</a>
                  }
                </li>
              }
            </ul>
            <h3>Connections</h3>
            @if (panel.connections.length === 0) {
              <p class="muted">No connections.</p>
            }
            <ul class="list">
              @for (c of panel.connections; track c) {
                <li>
                  <div class="item-title">{{ c.direction }} {{ c.relationship }}: {{ c.other.value }} ({{ c.other.type }})</div>
                  <div class="muted small">Confidence: {{ c.confidence }}</div>
                  @if (c.evidence.length > 0) {
                    <div class="evidence">
                      <div class="muted small">Evidence</div>
                      <ul class="list nested">
                        @for (ev of c.evidence; track ev) {
                          <li>
                            <div>{{ ev.title }} - {{ ev.source }} ({{ ev.confidence }})</div>
                            @if (ev.safeSourceUrl) {
                              <a [href]="ev.safeSourceUrl" target="_blank" rel="noopener noreferrer">Source</a>
                            }
                          </li>
                        }
                      </ul>
                    </div>
                  }
                </li>
              }
            </ul>
          }
        </div>
      </aside>
    </div>
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .page-head { display:flex; justify-content:space-between; gap:var(--sp-3); align-items:flex-start; flex-wrap:wrap; margin-bottom:var(--sp-3); }
      .page-head p { margin:var(--sp-1) 0 0; }
      .page-head a, .actions a { display:inline-flex; gap:var(--sp-1); align-items:center; }
      .layout { display:grid; grid-template-columns: minmax(0, 1.7fr) minmax(280px, 1fr); gap:var(--sp-4); }
      .graph-col { min-width: 0; }
      .cy-wrap { position: relative; }
      /* cork board behind the graph */
      .cy-container {
        width:100%; height:70vh; min-height:70vh; border:1px solid var(--border); border-radius:var(--radius);
        background-color:var(--surface-2);
        background-image:
          radial-gradient(ellipse at center, transparent 50%, var(--vignette) 100%),
          radial-gradient(var(--board-dot) 1.2px, transparent 1.8px),
          radial-gradient(var(--board-dot) 1.2px, transparent 1.8px);
        background-size:100% 100%, 9px 9px, 13px 13px;
        background-position:0 0, 0 0, 4px 6px;
        box-shadow:inset 0 0 0 6px var(--surface), inset 0 0 0 7px var(--border), var(--shadow-1);
      }
      .overlay { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; background:color-mix(in srgb, var(--bg) 70%, transparent); border-radius:var(--radius); padding:var(--sp-4); }
      .overlay[hidden] { display:none !important; }
      .overlay-card { display:flex; gap:var(--sp-2); align-items:center; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); padding:var(--sp-3) var(--sp-4); max-width:min(560px, 100%); box-shadow:var(--shadow-2); }
      .sk-dot { width:1rem; height:1rem; border-radius:50%; display:inline-block; }
      .controls { display:grid; gap:var(--sp-2); margin-bottom:var(--sp-3); padding:var(--sp-3); }
      .conf { display:grid; gap:var(--sp-1); }
      .types { display:flex; flex-wrap:wrap; gap:var(--sp-2) var(--sp-4); align-items:center; }
      .type-toggle { display:inline-flex; gap:var(--sp-1); align-items:center; }
      .type-toggle input { width:auto; }
      .legend { padding:var(--sp-2) var(--sp-3); margin-bottom:var(--sp-3); }
      .legend summary { cursor:pointer; display:inline-flex; gap:var(--sp-1); align-items:center; font-weight:600; list-style:none; }
      .legend summary::-webkit-details-marker { display:none; }
      .legend:not([open]) .chev { transform:rotate(-90deg); }
      .chev { transition:transform var(--dur) ease; }
      .legend-list { list-style:none; margin:var(--sp-2) 0 0; padding:0; display:flex; flex-wrap:wrap; gap:var(--sp-2) var(--sp-4); font-size:var(--fs-sm); }
      .legend-item { display:inline-flex; gap:var(--sp-1); align-items:center; }
      .groups { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:center; }
      .group-btn { display:inline-flex; gap:var(--sp-1); align-items:center; padding:0.2rem 0.6rem; font-size:var(--fs-sm); border-radius:var(--radius-pill); }
      .regroup { border-style:dashed; }
      .notice { padding:var(--sp-2) var(--sp-3); background:var(--surface-2); border:1px solid var(--warning); color:var(--text); border-radius:var(--radius-sm); margin-bottom:var(--sp-3); }
      .panel { max-height:calc(70vh + 220px); overflow:auto; margin:0; }
      .panel-header { display:flex; justify-content:space-between; gap:var(--sp-3); align-items:flex-start; margin-bottom:var(--sp-2); }
      .type-line { display:inline-flex; gap:var(--sp-1); align-items:center; }
      .value { font-weight:600; word-break:break-word; }
      .meta { font-size:var(--fs-sm); color:var(--text-muted); display:grid; gap:0.15rem; margin-bottom:var(--sp-3); }
      .small { font-size:var(--fs-sm); }
      .list { list-style:none; padding:0; margin:var(--sp-1) 0 var(--sp-3); display:grid; gap:var(--sp-2); }
      .list li { border-top:1px solid var(--border); padding-top:var(--sp-2); }
      .list.nested li { border-top:none; padding-top:var(--sp-1); }
      .item-title { font-weight:500; word-break:break-word; }
      .evidence { margin-top:var(--sp-1); }
      .error-block { display:block; margin:var(--sp-3) 0; }
      h3 { margin:var(--sp-3) 0 var(--sp-1); font-size:var(--fs-md); }
      @media (max-width: 900px) {
        .layout { grid-template-columns: 1fr; }
        .panel { max-height:none; }
      }
    `,
  ],
})
export class GraphPage implements AfterViewInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly graphService = inject(GraphService);
  private readonly ngZone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private readonly cyContainer = viewChild.required<ElementRef<HTMLDivElement>>("cyContainer");
  private readonly themeService = inject(ThemeService);
  readonly legendTypes = KNOWN_NODE_TYPES;

  cy?: Core;
  private resizeObserver?: ResizeObserver;
  private entitySub?: Subscription;
  private pendingExpandId: string | null = null;
  private investigationId = "";
  private readonly seedId = signal<string | null>(null);
  private readonly layoutVersion = signal(0);
  private lastLayoutVersion = 0;
  readonly cyReady = signal(false);
  readonly investigationIdParam = signal("");

  readonly loading = signal(true);
  readonly error = signal("");
  readonly notFound = signal(false);
  readonly panelLoading = signal(false);
  readonly panelError = signal("");
  readonly selectedNodeId = signal<string | null>(null);
  readonly selectedPanel = signal<EntityPanelView | null>(null);
  readonly truncated = signal(false);
  readonly limitMessage = signal("");
  readonly minConfidence = signal(0);
  readonly enabledTypes = signal<Set<string>>(new Set());
  readonly nodeTypes = signal<string[]>([]);
  readonly expandedNodeIds = signal<Set<string>>(new Set());

  readonly nodes = signal<GraphNode[]>([]);
  readonly edges = signal<GraphEdge[]>([]);
  /** Group ids the user opened ("group:<parentId>:<type>"). */
  readonly expandedGroups = signal<Set<string>>(new Set());
  /** Node to re-layout around after a group opens. */
  private layoutFocusId: string | null = null;

  /** What the canvas shows: filters first, then large sets of same-type leaves collapse into groups. */
  readonly display = computed(() => {
    const nodes = this.nodes();
    const edges = this.edges();
    const { visibleNodeIds, visibleEdgeIds } = applyFilters(nodes, edges, {
      minConfidence: this.minConfidence(),
      enabledTypes: this.enabledTypes(),
    });
    return groupLeaves(
      nodes.filter((n) => visibleNodeIds.has(n.id)),
      edges.filter((e) => visibleEdgeIds.has(e.id)),
      { seedId: this.seedId(), expanded: this.expandedGroups() }
    );
  });
  readonly groupList = computed(() =>
    this.display().groups.map((g) => ({ id: g.id, parentId: g.parentId, label: `${g.memberIds.length} ${pluralType(g.type, g.memberIds.length)}`, type: g.type }))
  );

  readonly canExpandSelected = computed(() => {
    const id = this.selectedNodeId();
    if (!id || this.panelLoading()) return false;
    if (this.expandedNodeIds().has(id)) return false;
    if (this.pendingExpandId === id) return false;
    return true;
  });

  constructor() {
    effect(() => {
      const ready = this.cyReady();
      const display = this.display();
      const seedId = this.seedId();
      const layoutVersion = this.layoutVersion();
      if (!ready || !this.cy) return;
      untracked(() => this.syncGraphToCy(display, seedId, layoutVersion));
    });

    // re-read the theme tokens when the theme changes
    effect(() => {
      this.themeService.theme();
      if (!this.cyReady() || !this.cy) return;
      const cy = this.cy;
      this.ngZone.runOutsideAngular(() => cy.style(this.cyStyle()));
    });

    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get("id");
      if (!id) {
        this.notFound.set(true);
        this.loading.set(false);
        this.error.set("Investigation not found");
        return;
      }
      this.investigationId = id;
      this.investigationIdParam.set(id);
      this.loadInitialGraph();
    });
  }

  /** Lazy loader for the Cytoscape library; replaceable in tests. */
  loadCytoscape: () => Promise<CytoscapeFactory> = () =>
    import("cytoscape").then((m) => ((m as any).default ?? m) as CytoscapeFactory);
  /** Settles when the current library load attempt has finished (success or failure). */
  cyLoad: Promise<void> = Promise.resolve();
  private destroyed = false;
  readonly libError = signal(false);

  ngAfterViewInit(): void {
    this.initCytoscape();
  }

  private initCytoscape(): void {
    if (this.cy || this.destroyed) return;
    this.libError.set(false);
    this.cyLoad = this.loadCytoscape().then(
      (factory) => {
        if (this.destroyed || this.cy) return;
        this.createCy(factory);
      },
      () => {
        if (this.destroyed) return;
        this.ngZone.run(() => {
          this.libError.set(true);
          this.loading.set(false);
          this.error.set("Failed to load the graph library");
        });
      }
    );
  }

  private createCy(cytoscape: CytoscapeFactory): void {
    this.ngZone.runOutsideAngular(() => {
      this.cy = cytoscape({
        container: this.cyContainer().nativeElement,
        elements: [],
        style: this.cyStyle(),
        layout: { name: "preset" },
        minZoom: 0.2,
        maxZoom: 2.5,
        wheelSensitivity: 0.2,
      });

      // hover highlights the neighborhood and dims the rest (classes only)
      this.cy.on("mouseover", "node", (evt) => {
        const cy = this.cy;
        if (!cy) return;
        cy.batch(() => {
          cy.elements().addClass("dimmed");
          evt.target.closedNeighborhood().removeClass("dimmed").addClass("highlighted");
        });
      });
      this.cy.on("mouseout", "node", () => {
        const cy = this.cy;
        if (!cy) return;
        cy.batch(() => cy.elements().removeClass("dimmed highlighted"));
      });

      this.cy.on("tap", "node", (evt) => {
        const nodeId = String(evt.target.id());
        if (evt.target.data("isGroup")) {
          const parentId = String(evt.target.data("parentId"));
          this.ngZone.run(() => this.openGroup(nodeId, parentId));
          return;
        }
        this.ngZone.run(() => this.selectNode(nodeId));
      });
      this.cy.on("tap", (evt) => {
        if (evt.target === this.cy) {
          this.ngZone.run(() => {
            this.selectedNodeId.set(null);
            this.selectedPanel.set(null);
            this.panelError.set("");
          });
        }
      });
    });

    this.ngZone.run(() => this.cyReady.set(true));

    this.resizeObserver = new ResizeObserver(() => this.resizeCy());
    this.resizeObserver.observe(this.cyContainer().nativeElement);
    window.addEventListener("resize", this.resizeCy);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.entitySub?.unsubscribe();
    window.removeEventListener("resize", this.resizeCy);
    this.resizeObserver?.disconnect();
    this.cy?.destroy();
  }

  retry(): void {
    if (!this.cy) this.initCytoscape();
    this.loadInitialGraph();
  }

  onConfidenceChange(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.minConfidence.set(Number.isFinite(value) ? value : 0);
  }

  openGroup(id: string, parentId: string): void {
    const next = new Set(this.expandedGroups());
    next.add(id);
    this.layoutFocusId = parentId;
    this.expandedGroups.set(next);
  }

  collapseGroups(): void {
    this.expandedGroups.set(new Set());
  }

  toggleType(type: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const next = new Set(this.enabledTypes());
    if (checked) next.add(type);
    else next.delete(type);
    this.enabledTypes.set(next);
  }

  expandSelected(): void {
    const id = this.selectedNodeId();
    if (!id || !this.canExpandSelected()) return;
    this.pendingExpandId = id;
    this.limitMessage.set("");

    this.graphService
      .getGraph(this.investigationId, id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          if (this.pendingExpandId === id) this.pendingExpandId = null;
          this.truncated.set(res.truncated);
          const merged = mergeGraph(
            { nodes: this.nodes(), edges: this.edges() },
            { nodes: res.nodes, edges: res.edges },
            500
          );
          if ("limitExceeded" in merged) {
            this.limitMessage.set("Expansion would exceed 500 nodes. Graph was not changed.");
            return;
          }
          this.nodes.set(merged.nodes);
          this.edges.set(merged.edges);
          const expanded = new Set(this.expandedNodeIds());
          expanded.add(id);
          this.expandedNodeIds.set(expanded);
          this.updateNodeTypes();
          this.layoutVersion.update((v) => v + 1);
        },
        error: (err: unknown) => {
          if (this.pendingExpandId === id) this.pendingExpandId = null;
          this.panelError.set(this.getErrorMessage(err, "Failed to expand node"));
        },
      });
  }

  private loadInitialGraph(): void {
    if (!this.investigationId) return;
    this.loading.set(true);
    this.error.set("");
    this.notFound.set(false);
    this.limitMessage.set("");
    this.selectedNodeId.set(null);
    this.selectedPanel.set(null);
    this.expandedNodeIds.set(new Set());
    this.expandedGroups.set(new Set());
    this.pendingExpandId = null;
    this.lastLayoutVersion = 0;
    this.entitySub?.unsubscribe();

    this.graphService
      .getGraph(this.investigationId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.seedId.set(res.seedId);
          this.nodes.set(res.nodes);
          this.edges.set(res.edges);
          this.truncated.set(res.truncated);
          this.updateNodeTypes(true);
          this.loading.set(false);
          this.layoutVersion.update((v) => v + 1);
        },
        error: (err: unknown) => {
          this.loading.set(false);
          if (err instanceof HttpErrorResponse && err.status === 404) {
            this.notFound.set(true);
            this.error.set("Investigation not found");
            return;
          }
          this.error.set(this.getErrorMessage(err, "Failed to load graph"));
        },
      });
  }

  private syncGraphToCy(display: ReturnType<typeof groupLeaves>, seedId: string | null, layoutVersion: number): void {
    const cy = this.cy;
    if (!cy) return;
    const elements = [
      ...toCytoscapeElements(display.nodes, display.edges),
      ...groupElements(display.groups),
    ] as ElementDefinition[];
    const desiredIds = new Set(elements.map((e) => String((e.data as any)["id"])));
    const shouldLayout = layoutVersion !== this.lastLayoutVersion;
    this.lastLayoutVersion = layoutVersion;
    const focusId = this.layoutFocusId;
    this.layoutFocusId = null;

    // first neighbour of each node, to place new nodes next to it instead of at 0,0
    const neighbour = new Map<string, string>();
    for (const el of elements) {
      const d = el.data as any;
      if (!d.source) continue;
      if (!neighbour.has(d.source)) neighbour.set(String(d.source), String(d.target));
      if (!neighbour.has(d.target)) neighbour.set(String(d.target), String(d.source));
    }

    this.ngZone.runOutsideAngular(() => {
      cy.batch(() => {
        cy.elements().forEach((el) => {
          if (!desiredIds.has(el.id())) el.remove();
        });
        for (const el of elements) {
          const id = String((el.data as any)["id"]);
          const existing = cy.getElementById(id);
          const classes = typeof el.classes === "string" ? el.classes : "";
          if (existing.empty()) {
            const anchor = neighbour.get(id);
            const at = anchor && !(el.data as any).source ? cy.getElementById(anchor) : null;
            if (at && at.nonempty() && at.isNode()) {
              const p = at.position();
              cy.add({ ...el, position: { x: p.x + (Math.random() - 0.5) * 60, y: p.y + (Math.random() - 0.5) * 60 } });
            } else {
              cy.add(el);
            }
          } else {
            existing.data(el.data);
            existing.classes(classes);
          }
        }
      });

      const animate = !prefersReducedMotion();
      if (shouldLayout && display.nodes.length + display.groups.length > 0) {
        const focusSel = untracked(() => this.selectedNodeId());
        const focus = focusSel ? cy.getElementById(focusSel) : cy.collection();
        const isInitial = untracked(() => this.expandedNodeIds().size === 0);
        if (isInitial || focus.empty()) {
          cy.layout({
            name: "concentric",
            animate: false,
            fit: true,
            padding: 40,
            concentric: (node: any) => (seedId && String(node.id()) === seedId ? 3 : node.data("isGroup") ? 2 : 1),
            levelWidth: () => 1,
            minNodeSpacing: 18,
          }).run();
        } else {
          focus.closedNeighborhood("node").layout({
            name: "cose",
            animate,
            animationDuration: 200,
            fit: false,
            nodeDimensionsIncludeLabels: true,
            padding: 20,
          }).run();
          cy.fit(cy.nodes(), 30);
        }
      } else if (focusId) {
        // a group opened: spread its members around the parent
        const parent = cy.getElementById(focusId);
        if (parent.nonempty()) {
          parent.closedNeighborhood("node").layout({
            name: "concentric",
            animate,
            animationDuration: 220,
            fit: false,
            concentric: (node: any) => (String(node.id()) === focusId ? 2 : 1),
            levelWidth: () => 1,
            boundingBox: { x1: parent.position().x - 260, y1: parent.position().y - 260, w: 520, h: 520 },
            minNodeSpacing: 10,
          }).run();
        }
      }
    });
  }

  private selectNode(nodeId: string): void {
    this.selectedNodeId.set(nodeId);
    this.panelError.set("");
    this.panelLoading.set(true);
    this.selectedPanel.set(null);
    this.entitySub?.unsubscribe();

    this.entitySub = this.graphService
      .getEntity(this.investigationId, nodeId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          if (this.selectedNodeId() !== nodeId) return; // stale response guard
          this.panelLoading.set(false);
          this.selectedPanel.set(this.toPanelView(detail));
        },
        error: (err: unknown) => {
          if (this.selectedNodeId() !== nodeId) return;
          this.panelLoading.set(false);
          this.panelError.set(this.getErrorMessage(err, "Failed to load entity details"));
        },
      });
  }

  private toPanelView(detail: EntityDetail): EntityPanelView {
    return {
      entity: detail.entity,
      findings: detail.findings.map((f) => ({ ...f, safeSourceUrl: safeExternalUrl(f.sourceUrl) })),
      connections: detail.connections.map((c) => ({
        ...c,
        evidence: c.evidence.map((ev) => ({ ...ev, safeSourceUrl: safeExternalUrl(ev.sourceUrl) })),
      })),
    };
  }

  private updateNodeTypes(resetEnabled = false): void {
    const types = Array.from(new Set(this.nodes().map((n) => n.type))).sort();
    this.nodeTypes.set(types);
    if (resetEnabled) {
      this.enabledTypes.set(new Set(types));
      return;
    }
    const current = this.enabledTypes();
    const next = new Set(types.filter((t) => current.has(t)));
    if (next.size === 0) types.forEach((t) => next.add(t));
    this.enabledTypes.set(next);
  }

  private readonly resizeCy = (): void => {
    const cy = this.cy;
    if (!cy) return;
    this.ngZone.runOutsideAngular(() => {
      cy.resize();
    });
  };

  /** Cytoscape style from the current theme tokens (CSS custom properties on <html>). */
  private cyStyle(): any[] {
    const css = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    const text = token("--text", "#f3ead9");
    const surface = token("--surface", "#221c16");
    const muted = token("--text-muted", "#c7b9a3");
    const primary = token("--primary", "#ff8a7a");
    const focus = token("--focus", "#f6c453");
    const danger = token("--danger", "#ff8a7a");
    const thread = token("--thread", "#e0503f");
    // unknown types keep the base style (neutral dashed-circle icon)
    const typeStyles = KNOWN_NODE_TYPES.map((t) => {
      const color = token(`--node-${t}`, muted);
      return { selector: `node.${t}`, style: { "border-color": color, "background-image": iconDataUri(this.iconFor(t), color) } };
    });
    return [
      {
        selector: "node",
        style: {
          label: "data(label)",
          "font-size": 10,
          color: text,
          "text-valign": "bottom",
          "text-margin-y": 6,
          "text-wrap": "ellipsis",
          "text-max-width": 110,
          "text-background-color": surface,
          "text-background-opacity": 0.85,
          "text-background-padding": 3,
          "text-background-shape": "roundrectangle",
          width: "data(size)",
          height: "data(size)",
          shape: "ellipse",
          "background-color": surface,
          "background-image": iconDataUri("circle-dashed", muted),
          "background-fit": "none",
          "background-width": "55%",
          "background-height": "55%",
          "border-width": 2,
          "border-color": muted,
          "transition-property": "opacity",
          "transition-duration": prefersReducedMotion() ? 0 : 150,
        },
      },
      ...typeStyles,
      { selector: "node.warning", style: { "border-width": 4, "border-color": danger } },
      { selector: "node:selected", style: { "overlay-color": focus, "overlay-opacity": 0.25, "overlay-padding": 8, "border-width": 4, "border-color": focus } },
      {
        selector: "edge",
        style: {
          width: "data(width)",
          "line-color": thread,
          "target-arrow-color": thread,
          "target-arrow-shape": "triangle",
          "arrow-scale": 1.1,
          "curve-style": "bezier",
          opacity: 0.7,
          "transition-property": "opacity",
          "transition-duration": prefersReducedMotion() ? 0 : 150,
        },
      },
      { selector: "edge.low-confidence", style: { "line-style": "dashed" } },
      {
        selector: "node.group",
        style: {
          shape: "round-rectangle",
          "border-style": "double",
          "border-width": 6,
          "font-size": 12,
          "font-weight": "bold",
          "background-width": "45%",
          "background-height": "45%",
        },
      },
      { selector: "edge.group-edge", style: { "line-style": "solid", opacity: 0.9 } },
      { selector: ".dimmed", style: { opacity: 0.15 } },
      { selector: "edge.highlighted", style: { "line-color": primary, "target-arrow-color": primary, opacity: 1 } },
    ];
  }

  iconFor(type: string): IconName {
    return NODE_TYPE_ICONS[type] ?? "circle-dashed";
  }

  typeToken(type: string): string {
    return KNOWN_NODE_TYPES.includes(type) ? type : "other";
  }

  private getErrorMessage(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const msg = err.error?.message;
      if (typeof msg === "string" && msg.trim()) return msg;
    }
    return fallback;
  }
}
