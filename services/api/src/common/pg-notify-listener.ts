import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { Socket, connect as connectTcp, isIP } from "node:net";
import { connect as connectTls, type ConnectionOptions as TlsConnectionOptions, type TLSSocket } from "node:tls";
import { Logger } from "@nestjs/common";
import { shouldRunBackgroundWorkers } from "./background-worker-runtime";

const PG_PROTOCOL_VERSION_3 = 196608;
const PG_SSL_REQUEST_CODE = 80877103;
const CHANNEL_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/u;
const INITIAL_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

export interface ParsedPgConnection {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslmode: string;
}

export function parsePgConnectionUrl(rawUrl: string | undefined): ParsedPgConnection | null {
  if (!rawUrl?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    return null;
  }
  const rawHost = parsed.searchParams.get("host")?.trim() || parsed.hostname;
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  let database: string;
  let user: string;
  let password: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/u, ""));
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    return null;
  }
  if (!host || !database || !user) return null;
  const rawPort = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(rawPort) || rawPort <= 0 || rawPort > 65535) return null;
  return {
    host,
    port: rawPort,
    user,
    password,
    database,
    sslmode: (parsed.searchParams.get("sslmode") ?? "prefer").trim().toLowerCase()
  };
}

export function buildPgTlsConnectOptions(
  cfg: Pick<ParsedPgConnection, "host" | "sslmode">,
  socket: Socket
): TlsConnectionOptions {
  const strictTls = cfg.sslmode === "verify-full" || cfg.sslmode === "verify-ca";
  const options: TlsConnectionOptions = {
    socket,
    rejectUnauthorized: strictTls
  };
  // RFC 6066 / Node DEP0123: TLS SNI servername must be a DNS hostname, never an IP literal.
  if (isIP(cfg.host) === 0) {
    options.servername = cfg.host;
  }
  return options;
}

export function isValidPgChannelName(channel: string): boolean {
  return CHANNEL_PATTERN.test(channel);
}

function encodeStartupMessage(user: string, database: string, applicationName: string): Buffer {
  const fields = Buffer.from(
    `user\0${user}\0database\0${database}\0application_name\0${applicationName}\0\0`,
    "utf8"
  );
  const packet = Buffer.allocUnsafe(8 + fields.length);
  packet.writeInt32BE(8 + fields.length, 0);
  packet.writeInt32BE(PG_PROTOCOL_VERSION_3, 4);
  fields.copy(packet, 8);
  return packet;
}

function encodeFrontendMessage(type: string, body: Buffer): Buffer {
  const packet = Buffer.allocUnsafe(5 + body.length);
  packet.writeUInt8(type.charCodeAt(0), 0);
  packet.writeInt32BE(4 + body.length, 1);
  body.copy(packet, 5);
  return packet;
}

function encodeSslRequest(): Buffer {
  const packet = Buffer.allocUnsafe(8);
  packet.writeInt32BE(8, 0);
  packet.writeInt32BE(PG_SSL_REQUEST_CODE, 4);
  return packet;
}

function encodeSimpleQuery(sql: string): Buffer {
  return encodeFrontendMessage("Q", Buffer.from(`${sql}\0`, "utf8"));
}

function encodeTerminate(): Buffer {
  return encodeFrontendMessage("X", Buffer.alloc(0));
}

function md5Hex(input: Buffer | string): string {
  return createHash("md5").update(input).digest("hex");
}

function sha256(input: Buffer): Buffer {
  return createHash("sha256").update(input).digest();
}

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function xorBuffers(left: Buffer, right: Buffer): Buffer {
  const result = Buffer.allocUnsafe(left.length);
  for (let i = 0; i < left.length; i += 1) {
    result[i] = left[i] ^ right[i];
  }
  return result;
}

interface ScramState {
  clientNonce: string;
  clientFirstBare: string;
  expectedServerSignature?: Buffer;
}

function parseScramAttributes(input: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of input.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    map[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return map;
}

export interface PgChannelSubscriptionHandlers {
  onNotification: (payload: string) => void;
  onReconnect?: () => void;
}

export interface PgNotifyClientOptions {
  connectionUrl: string;
  applicationName?: string;
  logger?: Pick<Logger, "warn" | "debug">;
}

/**
 * Lightweight zero-dependency PostgreSQL v3 wire-protocol LISTEN client.
 * Multiplexes multiple LISTEN channels over a single low-memory backend connection,
 * supports trust / cleartext / MD5 / SCRAM-SHA-256 / SSLRequest, and automatically
 * reconnects with exponential backoff on disconnect.
 */
export class PgNotifyClient {
  private readonly logger: Pick<Logger, "warn" | "debug">;
  private readonly config: ParsedPgConnection | null;
  private readonly applicationName: string;
  private readonly subscribers = new Map<string, Set<PgChannelSubscriptionHandlers>>();

  private socket?: Socket | TLSSocket;
  private buffer: Buffer = Buffer.alloc(0);
  private awaitingSslByte = false;
  private ready = false;
  private stopped = false;
  private reconnectAttempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private scramState?: ScramState;
  private pendingQueryAcks: Array<
    { kind: "listen"; channels: string[] } | { kind: "unlisten" }
  > = [];

  constructor(options: PgNotifyClientOptions) {
    this.logger = options.logger ?? new Logger(PgNotifyClient.name);
    this.config = parsePgConnectionUrl(options.connectionUrl);
    this.applicationName = options.applicationName ?? "jiangkong_notify_listener";
  }

  isConnected(): boolean {
    return this.ready && !this.stopped;
  }

  subscribe(channel: string, handlers: PgChannelSubscriptionHandlers): () => void {
    if (!isValidPgChannelName(channel)) {
      throw new Error(`Invalid PostgreSQL LISTEN channel name: ${channel}`);
    }
    let set = this.subscribers.get(channel);
    const isNewChannel = !set;
    if (!set) {
      set = new Set();
      this.subscribers.set(channel, set);
    }
    set.add(handlers);

    if (this.stopped) {
      this.stopped = false;
    }
    if (this.ready && isNewChannel) {
      this.sendListen(channel);
    } else if (
      this.ready &&
      !isNewChannel &&
      handlers.onReconnect &&
      !this.isChannelListenPending(channel)
    ) {
      queueMicrotask(() => {
        if (this.stopped || !this.ready || !this.subscribers.get(channel)?.has(handlers)) return;
        try {
          handlers.onReconnect?.();
        } catch {
          // Isolate subscriber callback failures.
        }
      });
    } else if (!this.socket && !this.reconnectTimer) {
      this.connect();
    }

    return () => {
      const current = this.subscribers.get(channel);
      if (!current) return;
      current.delete(handlers);
      if (current.size === 0) {
        this.subscribers.delete(channel);
        if (this.ready) {
          this.sendUnlisten(channel);
        }
      }
    };
  }

  subscriberCount(): number {
    let total = 0;
    for (const set of this.subscribers.values()) {
      total += set.size;
    }
    return total;
  }

  stop(): void {
    this.stopped = true;
    this.ready = false;
    this.scramState = undefined;
    this.pendingQueryAcks = [];
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const sock = this.socket;
    this.socket = undefined;
    this.buffer = Buffer.alloc(0);
    if (sock) {
      try {
        if (!sock.destroyed && sock.writable) {
          sock.write(encodeTerminate());
        }
      } catch {
        // Ignore teardown write failures.
      }
      sock.removeAllListeners();
      sock.destroy();
    }
  }

  private isChannelListenPending(channel: string): boolean {
    return this.pendingQueryAcks.some(
      (entry) => entry.kind === "listen" && entry.channels.includes(channel)
    );
  }

  private connect(): void {
    if (this.stopped || !this.config || this.socket) return;
    const cfg = this.config;
    this.buffer = Buffer.alloc(0);
    this.ready = false;
    this.scramState = undefined;
    this.pendingQueryAcks = [];

    const tcpSocket = connectTcp({ host: cfg.host, port: cfg.port });
    tcpSocket.setKeepAlive(true, 30_000);
    tcpSocket.unref?.();
    this.socket = tcpSocket;

    const wantSsl = cfg.sslmode !== "disable";
    this.awaitingSslByte = wantSsl;

    tcpSocket.on("connect", () => {
      if (this.stopped || this.socket !== tcpSocket) return;
      if (wantSsl) {
        tcpSocket.write(encodeSslRequest());
      } else {
        tcpSocket.write(encodeStartupMessage(cfg.user, cfg.database, this.applicationName));
      }
    });

    this.attachSocketHandlers(tcpSocket);
  }

  private attachSocketHandlers(sock: Socket | TLSSocket): void {
    sock.on("data", (chunk: Buffer) => {
      if (this.stopped || this.socket !== sock) return;
      this.handleData(chunk);
    });
    sock.on("error", () => {
      if (this.socket !== sock) return;
      this.handleDisconnect(sock);
    });
    sock.on("close", () => {
      if (this.socket !== sock) return;
      this.handleDisconnect(sock);
    });
  }

  private handleDisconnect(sock: Socket | TLSSocket): void {
    if (this.socket === sock) {
      this.socket = undefined;
    }
    sock.removeAllListeners();
    if (!sock.destroyed) sock.destroy();
    this.ready = false;
    this.awaitingSslByte = false;
    this.scramState = undefined;
    this.pendingQueryAcks = [];
    this.buffer = Buffer.alloc(0);

    if (this.stopped || this.subscribers.size === 0) return;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(
      MAX_RECONNECT_MS,
      INITIAL_RECONNECT_MS * Math.pow(2, Math.min(this.reconnectAttempts, 5))
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleData(chunk: Buffer): void {
    const cfg = this.config;
    if (!cfg || !this.socket) return;

    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    if (this.awaitingSslByte) {
      if (this.buffer.length < 1) return;
      const responseByte = this.buffer[0];
      this.buffer = this.buffer.subarray(1);
      this.awaitingSslByte = false;

      if (responseByte === 0x53 /* 'S' */) {
        const plainSocket = this.socket as Socket;
        plainSocket.removeAllListeners();
        const tlsSocket = connectTls(buildPgTlsConnectOptions(cfg, plainSocket));
        tlsSocket.unref?.();
        this.socket = tlsSocket;
        this.attachSocketHandlers(tlsSocket);
        tlsSocket.once("secureConnect", () => {
          if (this.stopped || this.socket !== tlsSocket) return;
          tlsSocket.write(encodeStartupMessage(cfg.user, cfg.database, this.applicationName));
        });
        return;
      }

      if (responseByte === 0x4e /* 'N' */) {
        if (cfg.sslmode === "require" || cfg.sslmode === "verify-ca" || cfg.sslmode === "verify-full") {
          this.handleDisconnect(this.socket);
          return;
        }
        this.socket.write(encodeStartupMessage(cfg.user, cfg.database, this.applicationName));
      } else {
        this.handleDisconnect(this.socket);
        return;
      }
    }

    while (this.buffer.length >= 5) {
      const msgType = String.fromCharCode(this.buffer[0]);
      const msgLength = this.buffer.readInt32BE(1);
      const totalLength = 1 + msgLength;
      if (msgLength < 4) {
        this.handleDisconnect(this.socket);
        return;
      }
      if (this.buffer.length < totalLength) {
        return;
      }
      const payload = this.buffer.subarray(5, totalLength);
      this.buffer =
        this.buffer.length === totalLength
          ? Buffer.alloc(0)
          : this.buffer.subarray(totalLength);
      this.handleBackendMessage(msgType, payload);
      if (!this.socket || this.stopped) return;
    }
  }

  private handleBackendMessage(type: string, payload: Buffer): void {
    switch (type) {
      case "R":
        this.handleAuthMessage(payload);
        break;
      case "Z":
        this.handleReadyForQuery();
        break;
      case "A":
        this.handleNotificationResponse(payload);
        break;
      case "E": {
        const fatal = this.extractErrorSeverity(payload);
        if (fatal === "FATAL" || fatal === "PANIC" || !this.ready) {
          this.logger.warn("PostgreSQL LISTEN 连接发生错误，将自动重连并由兜底扫描恢复");
          if (this.socket) this.handleDisconnect(this.socket);
        }
        break;
      }
      default:
        // Ignore ParameterStatus ('S'), BackendKeyData ('K'), CommandComplete ('C'), NoticeResponse ('N'), etc.
        break;
    }
  }

  private extractErrorSeverity(payload: Buffer): string {
    let nonLocalized = "";
    let localized = "";
    let offset = 0;
    while (offset < payload.length) {
      const fieldType = payload[offset];
      if (fieldType === 0) break;
      const end = payload.indexOf(0, offset + 1);
      if (end < 0) break;
      if (fieldType === 0x56 /* 'V' (non-localized, PG >= 9.6) */) {
        nonLocalized = payload.subarray(offset + 1, end).toString("utf8");
      } else if (fieldType === 0x53 /* 'S' (localized fallback) */) {
        localized = payload.subarray(offset + 1, end).toString("utf8");
      }
      offset = end + 1;
    }
    return nonLocalized || localized;
  }

  private handleAuthMessage(payload: Buffer): void {
    if (!this.socket || !this.config || payload.length < 4) return;
    const authType = payload.readInt32BE(0);
    switch (authType) {
      case 0: // AuthenticationOk
        if (this.scramState) {
          // Fail closed if SCRAM started but AuthenticationSASLFinal was skipped.
          this.handleDisconnect(this.socket);
          return;
        }
        break;
      case 3: // AuthenticationCleartextPassword
        this.socket.write(encodeFrontendMessage("p", Buffer.from(`${this.config.password}\0`, "utf8")));
        break;
      case 5: {
        // AuthenticationMD5Password
        const salt = payload.subarray(4, 8);
        const inner = md5Hex(`${this.config.password}${this.config.user}`);
        const outer = md5Hex(Buffer.concat([Buffer.from(inner, "utf8"), salt]));
        this.socket.write(encodeFrontendMessage("p", Buffer.from(`md5${outer}\0`, "utf8")));
        break;
      }
      case 10: {
        // AuthenticationSASL
        const mechanisms = payload
          .subarray(4)
          .toString("utf8")
          .split("\0")
          .filter(Boolean);
        if (!mechanisms.includes("SCRAM-SHA-256")) {
          this.handleDisconnect(this.socket);
          return;
        }
        const clientNonce = randomBytes(18).toString("base64");
        const clientFirstBare = `n=,r=${clientNonce}`;
        const clientFirstMessage = Buffer.from(`n,,${clientFirstBare}`, "utf8");
        this.scramState = { clientNonce, clientFirstBare };

        const mechBytes = Buffer.from("SCRAM-SHA-256\0", "utf8");
        const body = Buffer.allocUnsafe(mechBytes.length + 4 + clientFirstMessage.length);
        mechBytes.copy(body, 0);
        body.writeInt32BE(clientFirstMessage.length, mechBytes.length);
        clientFirstMessage.copy(body, mechBytes.length + 4);
        this.socket.write(encodeFrontendMessage("p", body));
        break;
      }
      case 11: {
        // AuthenticationSASLContinue
        if (!this.scramState) {
          this.handleDisconnect(this.socket);
          return;
        }
        const serverFirst = payload.subarray(4).toString("utf8");
        const attrs = parseScramAttributes(serverFirst);
        const fullNonce = attrs.r;
        const saltB64 = attrs.s;
        const iterations = Number(attrs.i);
        if (
          !fullNonce ||
          !fullNonce.startsWith(this.scramState.clientNonce) ||
          fullNonce.length <= this.scramState.clientNonce.length ||
          !saltB64 ||
          !Number.isInteger(iterations) ||
          iterations < 1
        ) {
          this.handleDisconnect(this.socket);
          return;
        }
        const salt = Buffer.from(saltB64, "base64");
        const saltedPassword = pbkdf2Sync(this.config.password, salt, iterations, 32, "sha256");
        const clientKey = hmacSha256(saltedPassword, "Client Key");
        const storedKey = sha256(clientKey);
        const serverKey = hmacSha256(saltedPassword, "Server Key");
        const clientFinalWithoutProof = `c=biws,r=${fullNonce}`;
        const authMessage = `${this.scramState.clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
        const clientSignature = hmacSha256(storedKey, authMessage);
        const clientProof = xorBuffers(clientKey, clientSignature).toString("base64");
        this.scramState.expectedServerSignature = hmacSha256(serverKey, authMessage);
        const clientFinal = `${clientFinalWithoutProof},p=${clientProof}`;
        this.socket.write(encodeFrontendMessage("p", Buffer.from(clientFinal, "utf8")));
        break;
      }
      case 12: {
        // AuthenticationSASLFinal
        const expected = this.scramState?.expectedServerSignature;
        const serverFinal = payload.subarray(4).toString("utf8");
        const attrs = parseScramAttributes(serverFinal);
        const actual = attrs.v ? Buffer.from(attrs.v, "base64") : undefined;
        if (
          !expected ||
          !actual ||
          actual.length !== expected.length ||
          !timingSafeEqual(actual, expected)
        ) {
          this.handleDisconnect(this.socket);
          return;
        }
        this.scramState = undefined;
        break;
      }
      default:
        this.handleDisconnect(this.socket);
        break;
    }
  }

  private handleReadyForQuery(): void {
    if (this.scramState) {
      if (this.socket) this.handleDisconnect(this.socket);
      return;
    }
    if (!this.ready) {
      this.ready = true;
      this.reconnectAttempts = 0;
      const channels = [...this.subscribers.keys()];
      if (channels.length > 0 && this.socket && !this.socket.destroyed) {
        const sql = channels.map((ch) => `LISTEN "${ch}"`).join("; ");
        this.pendingQueryAcks.push({ kind: "listen", channels });
        this.socket.write(encodeSimpleQuery(sql));
      }
      return;
    }

    const ack = this.pendingQueryAcks.shift();
    if (ack?.kind === "listen") {
      for (const channel of ack.channels) {
        const set = this.subscribers.get(channel);
        if (!set) continue;
        for (const handler of [...set]) {
          try {
            handler.onReconnect?.();
          } catch {
            // Isolate subscriber callback failures.
          }
        }
      }
    }
  }

  private handleNotificationResponse(payload: Buffer): void {
    if (payload.length < 6) return;
    const channelEnd = payload.indexOf(0, 4);
    if (channelEnd < 0) return;
    const channel = payload.subarray(4, channelEnd).toString("utf8");
    const msgEnd = payload.indexOf(0, channelEnd + 1);
    const message =
      msgEnd >= 0
        ? payload.subarray(channelEnd + 1, msgEnd).toString("utf8")
        : payload.subarray(channelEnd + 1).toString("utf8");
    const set = this.subscribers.get(channel);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler.onNotification(message);
      } catch {
        // Isolate subscriber callback failures.
      }
    }
  }

  private sendListen(channel: string): void {
    if (!this.ready || !this.socket || this.socket.destroyed) return;
    this.pendingQueryAcks.push({ kind: "listen", channels: [channel] });
    this.socket.write(encodeSimpleQuery(`LISTEN "${channel}"`));
  }

  private sendUnlisten(channel: string): void {
    if (!this.ready || !this.socket || this.socket.destroyed) return;
    this.pendingQueryAcks.push({ kind: "unlisten" });
    this.socket.write(encodeSimpleQuery(`UNLISTEN "${channel}"`));
  }
}

const sharedClients = new Map<string, PgNotifyClient>();

export interface SharedPgSubscriptionOptions {
  connectionUrl?: string;
  allowInTest?: boolean;
  onReconnect?: () => void;
}

/**
 * Subscribes to a PostgreSQL LISTEN channel over a single shared per-URL connection
 * (max 1 PG backend connection across all workers in the process; 0 when disabled).
 */
export function subscribeSharedPgChannel(
  channel: string,
  onNotification: (payload: string) => void,
  options: SharedPgSubscriptionOptions = {}
): () => void {
  const connectionUrl = (options.connectionUrl ?? process.env.DATABASE_URL)?.trim();
  if (!connectionUrl) return () => undefined;
  if (!options.allowInTest && !shouldRunBackgroundWorkers()) {
    return () => undefined;
  }
  if (!parsePgConnectionUrl(connectionUrl)) {
    return () => undefined;
  }

  let client = sharedClients.get(connectionUrl);
  if (!client) {
    client = new PgNotifyClient({ connectionUrl });
    sharedClients.set(connectionUrl, client);
  }
  const unsubscribe = client.subscribe(channel, {
    onNotification,
    onReconnect: options.onReconnect
  });

  let released = false;
  return () => {
    if (released) return;
    released = true;
    unsubscribe();
    if (client && client.subscriberCount() === 0) {
      client.stop();
      if (sharedClients.get(connectionUrl) === client) {
        sharedClients.delete(connectionUrl);
      }
    }
  };
}
