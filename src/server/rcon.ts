import dgram from 'node:dgram';
import { crc32 } from 'node:zlib';
import type { Player } from '../shared/types.js';

// BattlEye RCon protocol: 'BE' | crc32 (LE) of the rest | 0xFF | type | payload
const LOGIN = 0x00;
const COMMAND = 0x01;
const MESSAGE = 0x02;

const TIMEOUT_MS = 5000;
const KEEPALIVE_MS = 30_000;
const MAX_FAILURES = 2;

export function encodePacket(type: number, payload: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from([0xff, type]), payload]);
  const header = Buffer.alloc(6);
  header.write('BE', 0, 'ascii');
  header.writeUInt32LE(crc32(body), 2);
  return Buffer.concat([header, body]);
}

export function decodePacket(packet: Buffer): { type: number; payload: Buffer } | null {
  if (packet.length < 8 || packet.toString('ascii', 0, 2) !== 'BE' || packet[6] !== 0xff) return null;
  if (packet.readUInt32LE(2) !== crc32(packet.subarray(6))) return null;
  return { type: packet[7]!, payload: packet.subarray(8) };
}

interface Pending {
  parts: Buffer[];
  resolve: (response: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** Minimal BattlEye RCon client: login, commands with multi-part responses, keep-alive. */
export class RconClient {
  private socket?: dgram.Socket;
  private readonly pending = new Map<number, Pending>();
  private keepAlive?: NodeJS.Timeout;
  private sequence = 0;
  private failures = 0;
  /** Number of the last server message, to drop one sent again */
  private lastMessage: number | null = null;

  /** Called for messages the server sends on its own (chat, connects, ...). */
  onMessage?: (text: string) => void;

  get connected(): boolean {
    return this.socket !== undefined;
  }

  connect(host: string, port: number, password: string): Promise<void> {
    this.close();
    const socket = dgram.createSocket('udp4');

    return new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => {
        clearTimeout(timer);
        socket.removeAllListeners();
        socket.close();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('RCon login: no response')), TIMEOUT_MS);

      socket.once('error', fail);
      socket.on('message', (data) => {
        const packet = decodePacket(data);
        if (!packet) return;
        if (packet.type !== LOGIN) return this.handle(packet.type, packet.payload);

        clearTimeout(timer);
        if (packet.payload[0] !== 0x01) return fail(new Error('RCon login rejected'));
        socket.removeListener('error', fail);
        socket.on('error', () => this.close());
        this.socket = socket;
        this.failures = 0;
        // BattlEye counts per session: it ignores commands unless the numbering starts at 0 again.
        this.sequence = 0;
        this.lastMessage = null;
        this.keepAlive = setInterval(() => void this.command('').catch(() => {}), KEEPALIVE_MS);
        resolve();
      });
      socket.connect(port, host, () => socket.send(encodePacket(LOGIN, Buffer.from(password, 'ascii'))));
    });
  }

  command(command: string): Promise<string> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('RCon is not connected'));

    const sequence = this.sequence;
    this.sequence = (sequence + 1) & 0xff;

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(sequence);
        if (++this.failures >= MAX_FAILURES) this.close();
        reject(new Error('RCon: no response'));
      }, TIMEOUT_MS);
      this.pending.set(sequence, { parts: [], resolve, reject, timer });
      socket.send(encodePacket(COMMAND, Buffer.concat([Buffer.from([sequence]), Buffer.from(command, 'utf8')])));
    });
  }

  close(): void {
    clearInterval(this.keepAlive);
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('RCon connection closed'));
    }
    this.pending.clear();
    this.socket?.close();
    this.socket = undefined;
  }

  private handle(type: number, payload: Buffer): void {
    const sequence = payload[0];
    if (sequence === undefined) return;

    if (type === MESSAGE) {
      this.socket?.send(encodePacket(MESSAGE, Buffer.from([sequence])));
      // BattlEye sends a message again when the acknowledgement got lost.
      if (sequence === this.lastMessage) return;
      this.lastMessage = sequence;
      this.onMessage?.(payload.toString('utf8', 1));
      return;
    }
    if (type !== COMMAND) return;

    const pending = this.pending.get(sequence);
    if (!pending) return;

    // Multi-part response: sequence | 0x00 | total | index | data
    const multipart = payload.length >= 4 && payload[1] === 0x00;
    const total = multipart ? payload[2]! : 1;
    pending.parts[multipart ? payload[3]! : 0] = payload.subarray(multipart ? 4 : 1);
    if (pending.parts.filter(Boolean).length < total) return;

    clearTimeout(pending.timer);
    this.pending.delete(sequence);
    this.failures = 0;
    pending.resolve(Buffer.concat(pending.parts).toString('utf8'));
  }
}

/** A line of the `players` output. The address is left out: the manager keeps no IP addresses. */
export type RconPlayer = Omit<Player, 'since'>;

// `players` output: "0   127.0.0.1:2304    32   0123...cdef(OK) Name (Lobby)". The check after the
// GUID, `(OK)` or `(?)`, is not read: BattlEye may never verify it. A player still connecting has
// `-` and no check instead of a GUID, so the line does not match until the GUID is there.
const PLAYER_LINE = /^(\d+)\s+\S+:\d+\s+(-?\d+)\s+(\S+?)\([^)]*\)\s+(.*?)(\s+\(Lobby\))?$/;

export function parsePlayers(output: string): RconPlayer[] {
  return output.split('\n').flatMap((line) => {
    const match = PLAYER_LINE.exec(line.trim());
    if (!match) return [];
    const [, slot, ping, guid, name, lobby] = match;
    return [{ slot: Number(slot), ping: Number(ping), guid: guid!, name: name!, lobby: Boolean(lobby) }];
  });
}
