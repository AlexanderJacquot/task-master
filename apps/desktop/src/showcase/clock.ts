// The ideas demo (`ideas.html`) always opens on a working morning, 10:20, so the day has room
// left whenever it is looked at. Imported before anything that reads the time.
if (location.pathname.endsWith("/ideas.html")) {
  const Real = Date;
  const start = new Real();
  start.setHours(10, 20, 0, 0);
  const weekday = start.getDay();
  if (weekday === 6) start.setDate(start.getDate() + 2);
  if (weekday === 0) start.setDate(start.getDate() + 1);
  const shift = start.getTime() - Real.now();
  class DemoDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(Real.now() + shift);
      else super(...(args as [number]));
    }
    static override now() {
      return Real.now() + shift;
    }
  }
  globalThis.Date = DemoDate as DateConstructor;
}

export {};
