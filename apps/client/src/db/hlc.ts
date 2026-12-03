// Hybrid logical clock. Values are strings that sort in causal order:
//   <wall ms, 13 digits>:<counter, 4 base-36 chars>:<node id>
// Every device keeps one clock; the server merges fields by comparing them.

export interface Hlc {
  wall: number;
  counter: number;
  node: string;
}

export function formatHlc(h: Hlc): string {
  return `${String(h.wall).padStart(13, "0")}:${h.counter.toString(36).padStart(4, "0")}:${h.node}`;
}

export function parseHlc(text: string): Hlc {
  const [wall, counter, node] = text.split(":");
  if (!wall || !counter || !node) throw new Error(`bad HLC ${text}`);
  return { wall: Number(wall), counter: parseInt(counter, 36), node };
}

export class HlcClock {
  private last: Hlc;

  constructor(node: string, private readonly now: () => number = Date.now) {
    this.last = { wall: 0, counter: 0, node };
  }

  /** Next timestamp for a local event. */
  tick(): string {
    const wall = Math.max(this.now(), this.last.wall);
    this.last = { wall, counter: wall === this.last.wall ? this.last.counter + 1 : 0, node: this.last.node };
    return formatHlc(this.last);
  }

  /** Advances past a timestamp received from elsewhere (e.g. a pulled change). */
  observe(remote: string): void {
    const r = parseHlc(remote);
    const wall = Math.max(this.now(), this.last.wall, r.wall);
    let counter = 0;
    if (wall === this.last.wall && wall === r.wall) counter = Math.max(this.last.counter, r.counter) + 1;
    else if (wall === this.last.wall) counter = this.last.counter + 1;
    else if (wall === r.wall) counter = r.counter + 1;
    this.last = { wall, counter, node: this.last.node };
  }
}
