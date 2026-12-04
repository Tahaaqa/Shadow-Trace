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
import { applyFilters, isLowConfidenceEdge, mergeGraph, nodeSize, safeExternalUrl, toCytoscapeElements } from "../../core/graph/graph.utils";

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
  imports: [CommonModule, RouterLink],
  template: `
    <section class="card">
      <div class="topbar">
        <div>
          <h1>Investigation graph</h1>
          <p class="muted">Click a node to inspect evidence. Use Expand to load neighbors one hop at a time.</p>
        </div>
        <div class="actions">
          <a [routerLink]="['/timeline', investigationIdParam()]" [hidden]="!investigationIdParam()">Timeline</a>
          <a [routerLink]="['/report', investigationIdParam()]" [hidden]="!investigationIdParam()">Report</a>
          <a routerLink="/investigation">Back to investigations</a>
        </div>
      </div>
    
      <div class="layout">
        <div class="graph-col">
          <div class="controls card-lite">
            <label>Minimum confidence: {{ minConfidence().toFixed(2) }}
              <input type="range" min="0" max="1" step="0.05" [value]="minConfidence()" (input)="onConfidenceChange($event)" />
            </label>
            <div class="types">
              <span class="muted">Node types:</span>
              @for (t of nodeTypes(); track t) {
                <label class="type-toggle">
                  <input type="checkbox" [checked]="enabledTypes().has(t)" (change)="toggleType(t, $event)" />
                  <span>{{ t }}</span>
                </label>
              }
            </div>
          </div>
    
          <div class="legend card-lite" aria-label="Legend">
            <span class="legend-item"><span class="swatch email"></span>email</span>
            <span class="legend-item"><span class="swatch username"></span>username</span>
            <span class="legend-item"><span class="swatch domain"></span>domain</span>
            <span class="legend-item"><span class="swatch profile"></span>profile</span>
            <span class="legend-item"><span class="swatch breach"></span>breach</span>
            <span class="legend-item"><span class="swatch ip"></span>ip</span>
            <span class="legend-item"><span class="swatch warning"></span>warning border / ⚠</span>
            <span class="legend-item"><span class="dashed"></span>low-confidence edge (&lt;0.6)</span>
          </div>
    
          <div [hidden]="!truncated()" class="notice">Graph is truncated by the API (200-node cap). Some neighbors may be hidden.</div>
          <div [hidden]="!limitMessage()" class="notice">{{ limitMessage() }}</div>
    
          <div class="cy-wrap">
            <div
              #cyContainer
              class="cy-container"
              aria-label="Investigation graph"
              [attr.data-node-count]="nodes().length"
              [attr.data-edge-count]="edges().length"
            ></div>
    
            <div class="overlay" [hidden]="!(loading() || (!cyReady() && !error()))" role="status" aria-live="polite">
              <div class="overlay-card muted">Loading graph...</div>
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
    
        <aside class="panel card-lite">
          <h2>Node details</h2>
          <p class="muted" [hidden]="selectedNodeId()">Select a node to view details.</p>
    
          <div [hidden]="!panelLoading()" class="muted">Loading entity...</div>
          <div [hidden]="!panelError()" class="error">{{ panelError() }}</div>
    
          <div [hidden]="!selectedPanel()">
            @if (selectedPanel(); as panel) {
              <div class="panel-header">
                <div>
                  <div class="muted">{{ panel.entity.type }}</div>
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
                    <div class="muted">{{ f.category }} / {{ f.severity }} / {{ f.source }} / conf {{ f.confidence }}</div>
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
                    <div class="muted">Confidence: {{ c.confidence }}</div>
                    @if (c.evidence.length > 0) {
                      <div class="evidence">
                        <div class="muted">Evidence</div>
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
    </section>
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .topbar { display:flex; justify-content:space-between; gap:1rem; align-items:flex-start; }
      .layout { display:grid; grid-template-columns: minmax(0, 1.6fr) minmax(280px, 1fr); gap:1rem; }
      .graph-col { min-width: 0; }
      .cy-wrap { position: relative; }
      .cy-container { width:100%; height:62vh; min-height:360px; border:1px solid #dbe2ea; border-radius:8px; background:#fbfdff; }
      .overlay { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; background:rgba(255,255,255,0.72); border-radius:8px; padding:1rem; }
      .overlay[hidden] { display:none !important; }
      .overlay-card { background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem 1rem; max-width:min(560px, 100%); }
      .card-lite { border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem; background:#fff; }
      .controls { margin-bottom:0.75rem; display:grid; gap:0.5rem; }
      .types { display:flex; flex-wrap:wrap; gap:0.5rem 1rem; align-items:center; }
      .type-toggle { display:inline-flex; gap:0.35rem; align-items:center; font-weight:500; }
      .type-toggle input { width:auto; }
      .legend { display:flex; flex-wrap:wrap; gap:0.5rem 1rem; margin-bottom:0.75rem; font-size:0.9rem; }
      .legend-item { display:inline-flex; gap:0.35rem; align-items:center; }
      .swatch { width:12px; height:12px; display:inline-block; border:1px solid #334155; }
      .swatch.email { background:#2563eb; border-radius:50%; }
      .swatch.username { background:#16a34a; border-radius:2px; transform:rotate(45deg); }
      .swatch.domain { background:#ea580c; clip-path: polygon(50% 0, 100% 38%, 82% 100%, 18% 100%, 0 38%); border:none; }
      .swatch.profile { background:#7c3aed; border-radius:2px; }
      .swatch.breach { background:#dc2626; clip-path: polygon(50% 0, 0 100%, 100% 100%); border:none; }
      .swatch.ip { background:#0891b2; clip-path: polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%); border:none; }
      .swatch.warning { background:#fff; border:3px solid #dc2626; border-radius:50%; width:10px; height:10px; }
      .dashed { width:20px; border-top:2px dashed #475569; display:inline-block; }
      .notice { padding:0.5rem 0.75rem; background:#fff7ed; border:1px solid #fdba74; color:#9a3412; border-radius:6px; margin-bottom:0.75rem; }
      .panel { max-height:72vh; overflow:auto; }
      .panel-header { display:flex; justify-content:space-between; gap:0.75rem; align-items:flex-start; margin-bottom:0.5rem; }
      .value { font-weight:600; word-break:break-word; }
      .meta { font-size:0.9rem; color:#334155; display:grid; gap:0.15rem; margin-bottom:0.75rem; }
      .list { list-style:none; padding:0; margin:0.25rem 0 0.75rem; display:grid; gap:0.5rem; }
      .list li { border-top:1px solid #e2e8f0; padding-top:0.5rem; }
      .list.nested li { border-top:none; padding-top:0.25rem; }
      .item-title { font-weight:500; word-break:break-word; }
      .evidence { margin-top:0.35rem; }
      .error-block { margin:0.75rem 0; }
      h3 { margin:0.75rem 0 0.25rem; font-size:1rem; }
      @media (max-width: 900px) {
        .layout { grid-template-columns: 1fr; }
        .cy-container { height:50vh; min-height:300px; }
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
      const nodes = this.nodes();
      const edges = this.edges();
      const seedId = this.seedId();
      const layoutVersion = this.layoutVersion();
      if (!ready || !this.cy) return;
      this.syncGraphToCy(nodes, edges, seedId, layoutVersion);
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

      this.cy.on("tap", "node", (evt) => {
        const nodeId = String(evt.target.id());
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
    this.applyVisibility();
  }

  toggleType(type: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const next = new Set(this.enabledTypes());
    if (checked) next.add(type);
    else next.delete(type);
    this.enabledTypes.set(next);
    this.applyVisibility();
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

  private syncGraphToCy(nodes: GraphNode[], edges: GraphEdge[], seedId: string | null, layoutVersion: number): void {
    const cy = this.cy;
    if (!cy) return;
    const elements = toCytoscapeElements(nodes, edges) as ElementDefinition[];
    const desiredIds = new Set(elements.map((e) => String((e.data as any)["id"])));
    const shouldLayout = layoutVersion !== this.lastLayoutVersion;
    this.lastLayoutVersion = layoutVersion;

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
            cy.add(el);
          } else {
            existing.data(el.data);
            existing.classes(classes);
          }
        }
      });

      this.applyVisibilityToCy(cy);

      if (shouldLayout && nodes.length > 0) {
        const focusId = this.selectedNodeId();
        const focus = focusId ? cy.getElementById(focusId) : cy.collection();
        const isInitial = cy.nodes().length === nodes.length && this.expandedNodeIds().size === 0;
        if (isInitial || focus.empty()) {
          cy.layout({
            name: "concentric",
            animate: false,
            fit: true,
            padding: 30,
            concentric: (node: any) => (seedId && String(node.id()) === seedId ? 2 : 1),
            levelWidth: () => 1,
          }).run();
        } else {
          focus.closedNeighborhood("node").layout({
            name: "cose",
            animate: false,
            fit: false,
            nodeDimensionsIncludeLabels: true,
            padding: 20,
          }).run();
          cy.fit(cy.nodes(":visible"), 30);
        }
      }
    });
  }

  private applyVisibility(): void {
    const cy = this.cy;
    if (!cy) return;
    this.ngZone.runOutsideAngular(() => this.applyVisibilityToCy(cy));
  }

  private applyVisibilityToCy(cy: Core): void {
    const { visibleNodeIds, visibleEdgeIds } = applyFilters(this.nodes(), this.edges(), {
      minConfidence: this.minConfidence(),
      enabledTypes: this.enabledTypes(),
    });
    cy.nodes().forEach((n) => {
      n.style("display", visibleNodeIds.has(n.id()) ? "element" : "none");
    });
    cy.edges().forEach((e) => {
      e.style("display", visibleEdgeIds.has(e.id()) ? "element" : "none");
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

  private cyStyle(): any[] {
    return [
      {
        selector: "node",
        style: {
          label: "data(label)",
          "font-size": 10,
          color: "#0f172a",
          "text-valign": "bottom",
          "text-margin-y": 6,
          "text-wrap": "ellipsis",
          "text-max-width": 90,
          width: "data(size)",
          height: "data(size)",
          "border-width": 2,
          "border-color": "#334155",
          "background-color": "#64748b",
        },
      },
      { selector: "node.email", style: { "background-color": "#2563eb", shape: "ellipse" } },
      { selector: "node.username", style: { "background-color": "#16a34a", shape: "diamond" } },
      { selector: "node.domain", style: { "background-color": "#ea580c", shape: "pentagon" } },
      { selector: "node.profile", style: { "background-color": "#7c3aed", shape: "round-rectangle" } },
      { selector: "node.breach", style: { "background-color": "#dc2626", shape: "triangle" } },
      { selector: "node.ip", style: { "background-color": "#0891b2", shape: "hexagon" } },
      { selector: "node.warning", style: { "border-width": 4, "border-color": "#dc2626" } },
      { selector: "node:selected", style: { "border-width": 4, "border-color": "#0f172a" } },
      {
        selector: "edge",
        style: {
          width: "data(width)",
          "line-color": "#94a3b8",
          "target-arrow-color": "#94a3b8",
          "target-arrow-shape": "triangle",
          "curve-style": "bezier",
        },
      },
      { selector: "edge.low-confidence", style: { "line-style": "dashed" } },
    ];
  }

  private getErrorMessage(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const msg = err.error?.message;
      if (typeof msg === "string" && msg.trim()) return msg;
    }
    return fallback;
  }
}
