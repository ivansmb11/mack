/**
 * Client→server RFB gate, ported from Hermes' tools/bot_desktop/rfb_filter.py. noVNC's viewOnly is only a UI hint:
 * this stateful parser drops keyboard, pointer, clipboard and resize messages unless Iván holds the screen.
 * Xvnc runs `-SecurityTypes None`, so the handshake is fixed-size: 12-byte version, security choice, ClientInit.
 */

const SET_PIXEL_FORMAT = 0;
const SET_ENCODINGS = 2;
const FRAMEBUFFER_UPDATE_REQUEST = 3;
const KEY_EVENT = 4;
const POINTER_EVENT = 5;
const CLIENT_CUT_TEXT = 6;
const ENABLE_CONTINUOUS_UPDATES = 150;
const FENCE = 248;
const SET_DESKTOP_SIZE = 251;
/** noVNC only sends sub-type 0, Extended KeyEvent: keyboard input. */
const QEMU_MESSAGE = 255;
const INPUT_TYPES = new Set([KEY_EVENT, POINTER_EVENT, CLIENT_CUT_TEXT, SET_DESKTOP_SIZE, QEMU_MESSAGE]);

const LENGTH_WITH_TYPE_BYTE = new Map([
  [SET_PIXEL_FORMAT, 20],
  [FRAMEBUFFER_UPDATE_REQUEST, 10],
  [KEY_EVENT, 8],
  [POINTER_EVENT, 6],
  [ENABLE_CONTINUOUS_UPDATES, 10],
  [QEMU_MESSAGE, 12],
]);

/** Hermes launches Xvnc with this -MaxCutText; without a cap a viewer could make the relay buffer ~2 GiB. */
const MAX_CUT_TEXT = 256 * 1024;
const HANDSHAKE_BYTES = 12 + 1 + 1;

export class RfbClientFilter {
  private buf = Buffer.alloc(0);
  private handshakeLeft = HANDSHAKE_BYTES;

  /** `allowInput` is asked per message, so a takeover or hand-back applies to the very next event. */
  constructor(private readonly allowInput: () => boolean) {}

  /** Returns the bytes allowed through; throws on a message it cannot frame (the viewer then reconnects). */
  feed(chunk: Buffer): Buffer {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: Buffer[] = [];
    if (this.handshakeLeft) {
      const take = Math.min(this.handshakeLeft, this.buf.length);
      const head = Buffer.from(this.buf.subarray(0, take));
      this.handshakeLeft -= take;
      // Force ClientInit's shared flag so Iván's viewer never disconnects another one.
      if (this.handshakeLeft === 0) head[take - 1] = 1;
      out.push(head);
      this.buf = this.buf.subarray(take);
      if (this.handshakeLeft) return Buffer.concat(out);
    }
    for (;;) {
      const length = this.messageLength();
      if (length === null || this.buf.length < length) break;
      const message = this.buf.subarray(0, length);
      this.buf = this.buf.subarray(length);
      if (!INPUT_TYPES.has(message[0]) || this.allowInput()) out.push(Buffer.from(message));
    }
    return Buffer.concat(out);
  }

  private messageLength(): number | null {
    if (!this.buf.length) return null;
    const type = this.buf[0];
    const fixed = LENGTH_WITH_TYPE_BYTE.get(type);
    if (fixed) return fixed;
    switch (type) {
      case SET_ENCODINGS:
        return this.buf.length < 4 ? null : 4 + 4 * this.buf.readUInt16BE(2);
      case CLIENT_CUT_TEXT: {
        if (this.buf.length < 8) return null;
        // Extended clipboard declares a negative length.
        const size = Math.abs(this.buf.readInt32BE(4));
        if (size > MAX_CUT_TEXT) throw new Error("clipboard message too large");
        return 8 + size;
      }
      case FENCE:
        return this.buf.length < 9 ? null : 9 + this.buf[8];
      case SET_DESKTOP_SIZE:
        return this.buf.length < 8 ? null : 8 + 16 * this.buf[6];
      default:
        // Forwarding an unframeable message blind would let input hide behind it.
        throw new Error(`unknown RFB client message type ${type}`);
    }
  }
}
