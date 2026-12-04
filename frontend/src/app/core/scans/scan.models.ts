export type ScanStatus = 'running' | 'completed' | 'failed';

/** GET /api/scans/:id */
export interface Scan {
  id: string;
  investigationId: string;
  status: ScanStatus | string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

/** 202 body of POST /api/investigations/:id/scan */
export interface StartScanResponse {
  scanId: string;
  status: 'running';
}

export type ScanState =
  | { phase: 'starting' }
  | { phase: 'running'; scanId: string }
  | { phase: 'completed'; scanId: string }
  | { phase: 'failed'; scanId: string; message: string }
  | { phase: 'timeout'; scanId: string; message: string }
  | { phase: 'poll-error'; scanId: string; message: string }
  | { phase: 'error'; status: number; message: string };

export const STILL_RUNNING_MESSAGE = 'Still running, check again later';
export const POLL_ERROR_MESSAGE = 'Could not get the scan status. Check again later.';
export const ALREADY_RUNNING_MESSAGE = 'A scan is already running';
export const NOT_FOUND_MESSAGE = 'Investigation not found';
