import { InjectionToken } from '@angular/core';
import { Observable, SchedulerLike, Subscription, asyncScheduler } from 'rxjs';

export interface PollOptions {
  intervalMs: number;
  maxPolls: number;
  maxConsecutiveErrors: number;
  scheduler?: SchedulerLike;
}

export type PollEvent<T> =
  | { type: 'value'; value: T }
  | { type: 'done'; value: T }
  | { type: 'max-polls' }
  | { type: 'errors' };

/** Scheduler used for every poll timer; tests replace it with a virtual-time scheduler. */
export const POLL_SCHEDULER = new InjectionToken<SchedulerLike>('POLL_SCHEDULER', {
  providedIn: 'root',
  factory: () => asyncScheduler,
});

/**
 * Polls `fetch` every `intervalMs` (the first request also waits one interval).
 * - The next request is scheduled only after the previous one settled: never two in flight.
 * - Completes with 'done' when isDone(value), 'max-polls' after maxPolls requests,
 *   'errors' after maxConsecutiveErrors failed requests in a row.
 * - Unsubscribing cancels the pending timer and the in-flight request.
 */
export function pollUntil<T>(
  fetch: () => Observable<T>,
  isDone: (value: T) => boolean,
  opts: PollOptions
): Observable<PollEvent<T>> {
  const scheduler = opts.scheduler ?? asyncScheduler;
  return new Observable<PollEvent<T>>((subscriber) => {
    let polls = 0;
    let consecutiveErrors = 0;
    let timer: Subscription | null = null;
    let request: Subscription | null = null;
    let closed = false;

    const finish = (event: PollEvent<T>) => {
      if (closed) return;
      closed = true;
      subscriber.next(event);
      subscriber.complete();
    };

    const afterAttempt = () => {
      if (closed) return;
      if (polls >= opts.maxPolls) {
        finish({ type: 'max-polls' });
        return;
      }
      timer = scheduler.schedule(run, opts.intervalMs);
    };

    const onError = () => {
      consecutiveErrors++;
      if (consecutiveErrors >= opts.maxConsecutiveErrors) {
        finish({ type: 'errors' });
        return;
      }
      afterAttempt();
    };

    const run = () => {
      timer = null;
      if (closed || request) return;
      polls++;
      let settled = false;
      try {
        request = fetch().subscribe({
          next: (value) => {
            if (settled || closed) return;
            settled = true;
            request?.unsubscribe();
            request = null;
            consecutiveErrors = 0;
            if (isDone(value)) {
              finish({ type: 'done', value });
              return;
            }
            subscriber.next({ type: 'value', value });
            afterAttempt();
          },
          error: () => {
            if (settled || closed) return;
            settled = true;
            request = null;
            onError();
          },
          complete: () => {
            if (settled || closed) return;
            settled = true; // completed without a value counts as a failed request
            request = null;
            onError();
          },
        });
        if (settled) request = null; // synchronous source already settled
      } catch {
        if (!settled) {
          settled = true;
          request = null;
          onError();
        }
      }
    };

    timer = scheduler.schedule(run, opts.intervalMs);

    return () => {
      closed = true;
      timer?.unsubscribe();
      request?.unsubscribe();
      timer = null;
      request = null;
    };
  });
}
