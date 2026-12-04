import { Observable, Subject, VirtualTimeScheduler, defer, of, throwError } from 'rxjs';
import { PollEvent, pollUntil } from './scan.poller';

interface S { status: string }

describe('pollUntil (scan poller)', () => {
  let vts: VirtualTimeScheduler;
  const advance = (ms: number) => {
    const target = vts.frame + ms;
    vts.maxFrames = target;
    vts.flush();
    vts.frame = target; // the clock moves even when nothing ran
  };
  const opts = () => ({ intervalMs: 1500, maxPolls: 60, maxConsecutiveErrors: 3, scheduler: vts });
  const done = (s: S) => s.status === 'completed' || s.status === 'failed';

  beforeEach(() => {
    vts = new VirtualTimeScheduler();
  });

  it('never has two requests in flight at once', () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const pending: Subject<S>[] = [];
    const fetch = () =>
      new Observable<S>((sub) => {
        calls++;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const subj = new Subject<S>();
        pending.push(subj);
        const inner = subj.subscribe(sub);
        return () => {
          inFlight--;
          inner.unsubscribe();
        };
      });

    const events: PollEvent<S>[] = [];
    pollUntil(fetch, done, opts()).subscribe((e) => events.push(e));

    advance(1500);
    expect(calls).toBe(1);
    // a very slow request: time passes, no second request
    advance(30000);
    expect(calls).toBe(1);
    pending[0].next({ status: 'running' });
    expect(calls).toBe(1);
    advance(1499);
    expect(calls).toBe(1);
    advance(1);
    expect(calls).toBe(2);
    pending[1].next({ status: 'completed' });
    advance(100000);
    expect(calls).toBe(2);
    expect(maxInFlight).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['value', 'done']);
  });

  it('stops on completed', () => {
    const seq = ['running', 'running', 'completed'];
    let calls = 0;
    const events: PollEvent<S>[] = [];
    let completed = false;
    pollUntil(() => defer(() => of({ status: seq[calls++] })), done, opts()).subscribe({
      next: (e) => events.push(e),
      complete: () => (completed = true),
    });
    vts.flush();
    expect(calls).toBe(3);
    expect(completed).toBeTrue();
    expect(events[events.length - 1]).toEqual({ type: 'done', value: { status: 'completed' } });
    expect(vts.actions.length).toBe(0);
  });

  it('stops on failed', () => {
    let calls = 0;
    const events: PollEvent<S>[] = [];
    pollUntil(() => defer(() => of({ status: calls++ === 0 ? 'running' : 'failed' })), done, opts()).subscribe((e) => events.push(e));
    vts.flush();
    expect(calls).toBe(2);
    expect(events[events.length - 1]).toEqual({ type: 'done', value: { status: 'failed' } });
    expect(vts.actions.length).toBe(0);
  });

  it('stops after 60 polls with max-polls', () => {
    let calls = 0;
    const events: PollEvent<S>[] = [];
    pollUntil(() => defer(() => { calls++; return of({ status: 'running' }); }), done, opts()).subscribe((e) => events.push(e));
    vts.flush();
    expect(calls).toBe(60);
    expect(events.length).toBe(61); // 60 values, then max-polls
    expect(events.filter((e) => e.type === 'value').length).toBe(60);
    expect(events[60]).toEqual({ type: 'max-polls' });
    expect(vts.actions.length).toBe(0);
  });

  it('stops after 3 consecutive failed requests', () => {
    let calls = 0;
    const events: PollEvent<S>[] = [];
    pollUntil(() => defer(() => { calls++; return throwError(() => new Error('x')); }), done, opts()).subscribe((e) => events.push(e));
    vts.flush();
    expect(calls).toBe(3);
    expect(events).toEqual([{ type: 'errors' }]);
    expect(vts.actions.length).toBe(0);
  });

  it('a success resets the consecutive error count', () => {
    // err, err, ok, err, err, ok, completed
    const plan: Array<'e' | 'r' | 'c'> = ['e', 'e', 'r', 'e', 'e', 'r', 'c'];
    let i = 0;
    const events: PollEvent<S>[] = [];
    pollUntil(
      () => defer(() => {
        const p = plan[i++];
        return p === 'e' ? throwError(() => new Error('x')) : of({ status: p === 'r' ? 'running' : 'completed' });
      }),
      done,
      opts()
    ).subscribe((e) => events.push(e));
    vts.flush();
    expect(i).toBe(7);
    expect(events[events.length - 1].type).toBe('done');
  });

  it('a request that completes without a value counts as an error', () => {
    let calls = 0;
    const events: PollEvent<S>[] = [];
    pollUntil(() => defer(() => { calls++; return new Observable<S>((s) => s.complete()); }), done, opts()).subscribe((e) => events.push(e));
    vts.flush();
    expect(calls).toBe(3);
    expect(events).toEqual([{ type: 'errors' }]);
  });

  it('stops on unsubscribe (destroy): no timer survives and the in-flight request is cancelled', () => {
    let calls = 0;
    const subj = new Subject<S>();
    const sub = pollUntil(() => { calls++; return subj.asObservable(); }, done, opts()).subscribe();
    advance(1500);
    expect(calls).toBe(1);
    expect(subj.observed).toBeTrue();
    sub.unsubscribe();
    expect(subj.observed).toBeFalse();
    expect(vts.actions.length).toBe(0);

    // also when unsubscribed while waiting for the timer
    let calls2 = 0;
    const sub2 = pollUntil(() => { calls2++; return of({ status: 'running' }); }, done, opts()).subscribe();
    advance(1500);
    expect(calls2).toBe(1);
    expect(vts.actions.length).toBe(1);
    sub2.unsubscribe();
    expect(vts.actions.length).toBe(0);
    advance(100000);
    expect(calls2).toBe(1);
  });
});
