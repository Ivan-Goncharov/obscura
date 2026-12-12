import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../themes/editorial/assets/js/lightbox.js', import.meta.url), 'utf8');
type WheelEvent = { originalEvent: { deltaX: number; deltaY: number; deltaMode?: number; ctrlKey?: boolean }; preventDefault(): void };

function fixture(count = 3, zoomed = false) {
  const callbacks: Record<string, (event: WheelEvent) => void> = {};
  const timers = new Map<number, { callback: () => void; at: number }>();
  const clock = { now: 0 };
  let timerId = 0;
  let click: ((event: { target: { closest(): typeof item }; preventDefault(): void }) => void) | undefined;
  const calls: string[] = [];
  const slide = {
    zoomLevels: { fit: 1 }, currZoomLevel: zoomed ? 2 : 1,
    pan: { x: 20, y: 30 }, panTo: (x: number, y: number) => calls.push(`pan:${x}:${y}`),
  };
  const pswp = {
    element: { clientWidth: 1000, clientHeight: 800, classList: { toggle() {} } },
    currSlide: slide, currIndex: 0, ui: { registerElement() {} },
    on(name: string, fn: (event: WheelEvent) => void) { callbacks[name] = fn; },
    addFilter() {}, init() {}, getNumItems: () => count,
    next: () => calls.push('next'), prev: () => calls.push('prev'),
  };
  class PhotoSwipe { constructor(_options: unknown) { return pswp; } }
  const img = { alt: '', complete: false, naturalWidth: 0 };
  const item = { querySelector: () => img, getAttribute: (name: string) => ({
    'data-pswp-src': '/x.jpg', 'data-pswp-width': '100', 'data-pswp-height': '100',
  } as Record<string, string>)[name] || '' };
  const grid = {
    getAttribute: () => '', querySelectorAll: () => Array.from({ length: count }, () => item),
    addEventListener(_name: string, fn: (event: { target: { closest(): typeof item }; preventDefault(): void }) => void) { click = fn; },
  };
  class FakeDate extends Date { static now() { return clock.now; } }
  const context = {
    PhotoSwipe,
    window: {
      innerWidth: 1000, matchMedia: () => ({ matches: true }),
      setTimeout(fn: () => void, delay: number) { const id = ++timerId; timers.set(id, { callback: fn, at: clock.now + delay }); return id; },
      clearTimeout(id: number) { timers.delete(id); },
    },
    Date: FakeDate,
    document: {
      readyState: 'complete', querySelectorAll: () => [grid],
      addEventListener() {},
    },
    console,
  };
  runInNewContext(source, context);
  click!({ target: { closest: () => item }, preventDefault() {} });
  function wheel(dx: number, dy = 0, options: Record<string, unknown> = {}) {
    let prevented = false;
    callbacks.wheel({ originalEvent: { deltaX: dx, deltaY: dy, deltaMode: 0, ...options }, preventDefault() { prevented = true; } });
    return prevented;
  }
  function advance(ms: number) {
    clock.now += ms;
    for (const [id, timer] of Array.from(timers)) {
      if (timer.at <= clock.now) { timers.delete(id); timer.callback(); }
    }
  }
  function pause() { advance(180); }
  function reopen() { click!({ target: { closest: () => item }, preventDefault() {} }); }
  return { calls, wheel, pause, advance, reopen, callbacks, pendingTimers: () => timers.size };
}

describe('PhotoSwipe horizontal wheel navigation', () => {
  it('navigates next and previous after accumulating 50 pixels', () => {
    const next = fixture();
    next.wheel(30); expect(next.calls).toEqual([]);
    next.wheel(20); expect(next.calls).toEqual(['next']);
    const previous = fixture();
    previous.wheel(-55); expect(previous.calls).toEqual(['prev']);
  });

  it('ignores weak motion and fires only once during an inertial burst', () => {
    const f = fixture();
    f.wheel(25); f.wheel(30); f.wheel(60); f.wheel(12);
    expect(f.calls).toEqual(['next']);
  });

  it('allows a second gesture after the pause', () => {
    const f = fixture();
    f.wheel(55); f.pause(); f.wheel(-55);
    expect(f.calls).toEqual(['next', 'prev']);
  });

  it('recognizes three swipes through decaying tails before the 180 ms pause', () => {
    const f = fixture(8);
    function send(deltaX: number, deltaY = 0, gap = 75) {
      f.advance(gap);
      f.wheel(deltaX, deltaY);
    }
    // Initial small vertical noise, then three acceleration / inertia cycles.
    send(0, 1);
    send(12, 0); send(36, 0); send(70, 0);
    send(40); send(15); send(7); send(3); send(1);
    send(1); send(2); send(5); send(10); send(18); send(32);
    send(40); send(15); send(7); send(3); send(1);
    send(1); send(2); send(5); send(10); send(18); send(32);
    expect(f.calls).toEqual(['next', 'next', 'next']);
  });

  it('recognizes renewed movement after a long pause and vertical-only opening noise', () => {
    const f = fixture();
    f.advance(1); f.wheel(0, 1);
    f.advance(2100); f.wheel(70, 0);
    expect(f.calls).toEqual(['next']);
  });

  it('recognizes a reversed gesture before the pause without duplicating the old direction', () => {
    const f = fixture();
    f.wheel(60);
    f.advance(40); f.wheel(-60);
    expect(f.calls).toEqual(['next', 'prev']);
  });

  it('leaves diagonal and vertical motion to PhotoSwipe', () => {
    const f = fixture();
    expect(f.wheel(50, 40)).toBe(false);
    expect(f.wheel(80, 0)).toBe(false);
    expect(f.wheel(20, 20)).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('keeps the initial axis when later deltas become dominant on the other axis', () => {
    const horizontal = fixture();
    horizontal.wheel(80, 0); horizontal.wheel(0, 100);
    expect(horizontal.calls).toEqual(['next']);
    const vertical = fixture();
    vertical.wheel(0, 80); vertical.wheel(100, 0);
    expect(vertical.calls).toEqual([]);
  });

  it('does not lock an axis on a zero delta event', () => {
    const f = fixture();
    f.wheel(0, 0); f.wheel(60, 0);
    expect(f.calls).toEqual(['next']);
  });

  it('preserves ctrl wheel for pinch zoom', () => {
    const f = fixture();
    expect(f.wheel(100, 0, { ctrlKey: true })).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('pans horizontally while zoomed', () => {
    const f = fixture(3, true);
    expect(f.wheel(60)).toBe(true);
    expect(f.calls).toEqual(['pan:-40:30']);
  });

  it('does not navigate when only one photo is open', () => {
    const f = fixture(1);
    f.wheel(60);
    expect(f.calls).toEqual([]);
  });

  it('clears a pending gesture on close before reopening', () => {
    const f = fixture();
    f.wheel(30);
    f.callbacks.close({ originalEvent: { deltaX: 0, deltaY: 0 }, preventDefault() {} });
    expect(f.pendingTimers()).toBe(0);
    f.reopen();
    f.wheel(30);
    expect(f.calls).toEqual([]);
  });
});
