export type ScanInputType = "email" | "username" | "domain";

export interface ProviderContext {
  investigationId: string;
  inputType: ScanInputType;
  inputValue: string;
  scanNumber: number;
  signal: AbortSignal;
  /** Called once the external tool has assigned its own scan id (stored in Scan.externalScanId). */
  onExternalScanId?: (externalScanId: string) => void;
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
  /** Finding source, e.g. "spiderfoot:sfp_accounts". Defaults to the provider's legacy source. */
  source?: string;
}

export interface ProviderResult {
  entities: ProviderEntity[];
  edges: ProviderEdge[];
  findings: ProviderFinding[];
}

export interface ScanProvider {
  name: string;
  /** Overall timeout for one run; defaults to SCAN_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Max runs of this provider at the same time in this process; when reached the provider is skipped. */
  maxConcurrent?: number;
  /** Finding "source" values owned by this provider (used for stale-finding removal). */
  findingSource: string | RegExp;
  supports(inputType: ScanInputType): boolean;
  run(ctx: ProviderContext): Promise<ProviderResult>;
}

/** Error with a message that is safe to store and show (no target, credentials or bodies). */
export class ProviderError extends Error {
  constructor(public readonly safeMessage: string) {
    super(safeMessage);
    this.name = "ProviderError";
  }
}
