import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { ActivatedRoute, convertToParamMap } from "@angular/router";
import { BehaviorSubject, Subject, of } from "rxjs";
import { GraphPage } from "./graph.page";
import { GraphService } from "../../core/graph/graph.service";
import { GraphResponse } from "../../core/graph/graph.model";

describe("GraphPage", () => {
  const graphResponse: GraphResponse = {
    seedId: "n1",
    truncated: false,
    nodes: [
      { id: "n1", type: "email", value: "seed@example.com", confidence: 1, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z", degree: 2, warning: false },
      { id: "n2", type: "username", value: "user1", confidence: 0.9, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z", degree: 1, warning: false },
      { id: "n3", type: "domain", value: "example.com", confidence: 0.8, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z", degree: 1, warning: false },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", relationship: "USES_EMAIL", confidence: 0.9, firstSeenAt: "2026-01-01T00:00:00.000Z", evidenceCount: 1 },
      { id: "e2", from: "n1", to: "n3", relationship: "OWNS_DOMAIN", confidence: 0.8, firstSeenAt: "2026-01-01T00:00:00.000Z", evidenceCount: 1 },
    ],
  };

  function setup(graph$: any, params$ = of(convertToParamMap({ id: "inv1" }))) {
    const graphService = {
      getGraph: jasmine.createSpy("getGraph").and.returnValue(graph$),
      getEntity: jasmine.createSpy("getEntity").and.returnValue(of({
        entity: { id: "n1", type: "email", value: "seed@example.com", confidence: 1, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z" },
        findings: [],
        connections: [],
      })),
    };

    TestBed.configureTestingModule({
      imports: [GraphPage],
      providers: [
        provideRouter([]),
        { provide: GraphService, useValue: graphService },
        { provide: ActivatedRoute, useValue: { paramMap: params$ } },
      ],
    });

    const fixture: ComponentFixture<GraphPage> = TestBed.createComponent(GraphPage);
    return { fixture, component: fixture.componentInstance, graphService };
  }

  it("while graph request pending, .cy-container exists and cy is created", async () => {
    const pending = new Subject<GraphResponse>();
    const { fixture, component } = setup(pending.asObservable());
    fixture.detectChanges(); // ngOnInit/constructor subscriptions
    await component.cyLoad;
    fixture.detectChanges();

    const container: HTMLElement | null = fixture.nativeElement.querySelector(".cy-container");
    expect(container).not.toBeNull();
    expect(component.cyReady()).toBeTrue();
  });

  it("when mocked graph resolves with 3 nodes and 2 edges, cy contains exactly 3 nodes and 2 edges", async () => {
    const { fixture, component } = setup(of(graphResponse));
    fixture.detectChanges();
    await component.cyLoad;
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.cy?.nodes().length).toBe(3);
    expect(component.cy?.edges().length).toBe(2);
    const container: HTMLElement = fixture.nativeElement.querySelector(".cy-container");
    expect(container.getAttribute("data-node-count")).toBe("3");
    expect(container.getAttribute("data-edge-count")).toBe("2");
  });

  it("when data resolves before view init, nodes are still added", async () => {
    const immediate = new BehaviorSubject<GraphResponse>(graphResponse);
    const { fixture, component } = setup(immediate.asObservable());
    // detectChanges runs full lifecycle; data already available from BehaviorSubject
    fixture.detectChanges();
    await component.cyLoad;
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.cyReady()).toBeTrue();
    expect(component.cy?.nodes().length).toBe(3);
    expect(component.cy?.edges().length).toBe(2);
  });

  it("shows loading until the library resolves, then the error state with Retry when the import fails", async () => {
    const pending = new Subject<GraphResponse>();
    const { fixture, component } = setup(pending.asObservable());
    component.loadCytoscape = () => Promise.reject(new Error("chunk load failed"));
    fixture.detectChanges();
    await component.cyLoad;
    fixture.detectChanges();

    expect(component.cyReady()).toBeFalse();
    expect(component.error()).toBe("Failed to load the graph library");
    const alert: HTMLElement = fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert.textContent).toContain("Failed to load the graph library");

    // Retry loads the library again and creates cy
    component.loadCytoscape = () => import("cytoscape").then((m: any) => m.default ?? m);
    component.retry();
    await component.cyLoad;
    fixture.detectChanges();
    expect(component.cyReady()).toBeTrue();
  });
});
