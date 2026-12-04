// UUIDv7 (RFC 9562): time-ordered ids generated on the device, so rows made
// offline never collide and sort by creation time. Ids made in the same
// millisecond keep increasing (RFC 9562, 6.2 method 2: the random tail is
// incremented), so sorting by id gives the order they were made in.
let lastMs = -1;
let last: Uint8Array<ArrayBuffer> | null = null;

export function uuidv7(now: number = Date.now()): string {
  let bytes: Uint8Array<ArrayBuffer>;
  if (last && now <= lastMs) {
    bytes = last.slice();
    // +1 on the 56-bit tail (bytes 9..15); byte 8 keeps the variant bits.
    for (let i = 15; i >= 9; i--) {
      bytes[i] = (bytes[i]! + 1) & 0xff;
      if (bytes[i] !== 0) break;
    }
  } else {
    bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    // Leave room to count up within this millisecond.
    bytes[9] = bytes[9]! & 0x7f;
    let ms = now;
    for (let i = 5; i >= 0; i--) {
      bytes[i] = ms % 256;
      ms = Math.floor(ms / 256);
    }
    bytes[6] = (bytes[6]! & 0x0f) | 0x70;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    lastMs = now;
  }
  last = bytes;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
