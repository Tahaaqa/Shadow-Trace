export type ScanInputType = "email" | "username" | "domain";

export interface ProviderContext {
  investigationId: string;
  inputType: ScanInputType;
  inputValue: string;
  scanNumber: number;
  signal: AbortSignal;
}

export interface ProviderEntity {
  type: string;
  value: string;
  confidence: number;
}

export interface ProviderEdge {
  fromRef: string;
  toRef: string;
  relationship: string;
  confidence: number;
  evidenceKey?: string;
}

export interface ProviderFinding {
  entityRef: string;
  category: string;
  severity: string;
  title: string;
  sourceUrl?: string;
  confidence: number;
  key: string;
}

export interface ProviderResult {
  entities: ProviderEntity[];
  edges: ProviderEdge[];
  findings: ProviderFinding[];
}

export interface ScanProvider {
  name: string;
  supports(inputType: ScanInputType): boolean;
  run(ctx: ProviderContext): Promise<ProviderResult>;
}
