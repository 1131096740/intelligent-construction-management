import { createHmac, pbkdf2Sync } from "node:crypto";
import { createServer, type AddressInfo, type Server, Socket } from "node:net";
import {
  PgNotifyClient,
  buildPgTlsConnectOptions,
  isValidPgChannelName,
  parsePgConnectionUrl
} from "./pg-notify-listener";

function encodeBackend(type: string, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(5 + payload.length);
  frame.writeUInt8(type.charCodeAt(0), 0);
  frame.writeInt32BE(4 + payload.length, 1);
  payload.copy(frame, 5);
  return frame;
}

function encodeAuthInt(code: number, extra: Buffer = Buffer.alloc(0)): Buffer {
  const payload = Buffer.allocUnsafe(4 + extra.length);
  payload.writeInt32BE(code, 0);
  extra.copy(payload, 4);
  return encodeBackend("R", payload);
}

function encodeReadyForQuery(): Buffer {
  return encodeBackend("Z", Buffer.from("I", "ascii"));
}

function encodeCommandComplete(tag = "LISTEN"): Buffer {
  return encodeBackend("C", Buffer.from(`${tag}\0`, "utf8"));
}

function encodeNotification(channel: string, payloadText: string): Buffer {
  const pid = Buffer.alloc(4);
  pid.writeInt32BE(42, 0);
  return encodeBackend("A", Buffer.concat([pid, Buffer.from(`${channel}\0${payloadText}\0`, "utf8")]));
}

function encodeErrorResponse(fields: Array<[string, string]>): Buffer {
  const parts = fields.map(([code, value]) => Buffer.from(`${code}${value}\0`, "utf8"));
  parts.push(Buffer.from([0]));
  return encodeBackend("E", Buffer.concat(parts));
}

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function startMockPgServer(
  onConnection: (socket: Socket) => void
): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    onConnection(sock);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    port,
    close: async () => {
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

describe("pg-notify-listener", () => {
  describe("parsePgConnectionUrl & buildPgTlsConnectOptions", () => {
    it("strips IPv6 brackets and handles malformed percent-encoding without throwing", () => {
      const ipv6 = parsePgConnectionUrl("postgresql://user:p%40ss@[::1]:5433/jiangkong?sslmode=disable");
      expect(ipv6).toEqual({
        host: "::1",
        port: 5433,
        user: "user",
        password: "p@ss",
        database: "jiangkong",
        sslmode: "disable"
      });

      expect(parsePgConnectionUrl("postgresql://user:%ZZ@127.0.0.1:5432/db")).toBeNull();
      expect(parsePgConnectionUrl("postgresql://%E0%A4%A:pw@127.0.0.1:5432/db")).toBeNull();
      expect(parsePgConnectionUrl("http://user:pw@127.0.0.1:5432/db")).toBeNull();
      expect(isValidPgChannelName("jg_duty_notification_outbox")).toBe(true);
      expect(isValidPgChannelName("bad;DROP TABLE")).toBe(false);
    });

    it("omits TLS SNI servername for IP literals (preventing Node DEP0123) and preserves it for hostnames", () => {
      const dummySocket = new Socket();
      try {
        const ipv4Opts = buildPgTlsConnectOptions({ host: "127.0.0.1", sslmode: "prefer" }, dummySocket);
        expect(ipv4Opts.servername).toBeUndefined();
        expect(ipv4Opts.rejectUnauthorized).toBe(false);

        const ipv6Opts = buildPgTlsConnectOptions({ host: "::1", sslmode: "require" }, dummySocket);
        expect(ipv6Opts.servername).toBeUndefined();
        expect(ipv6Opts.rejectUnauthorized).toBe(false);

        const dnsOpts = buildPgTlsConnectOptions({ host: "pg.internal.example", sslmode: "verify-full" }, dummySocket);
        expect(dnsOpts.servername).toBe("pg.internal.example");
        expect(dnsOpts.rejectUnauthorized).toBe(true);
      } finally {
        dummySocket.destroy();
      }
    });
  });

  describe("PG v3 wire protocol, SCRAM-SHA-256 & LISTEN ack ordering", () => {
    it("delivers onReconnect ONLY after PG acknowledges LISTEN with ReadyForQuery on initial connect, late subscribe, and reconnect", async () => {
      const seenQueries: string[] = [];
      let releaseListenAck: (() => void) | null = null;
      let connCount = 0;
      let latestSocket: Socket | null = null;

      const mock = await startMockPgServer((sock) => {
        connCount += 1;
        latestSocket = sock;
        let startupDone = false;
        let buf = Buffer.alloc(0);

        sock.on("data", (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (!startupDone) {
            if (buf.length < 4) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            buf = buf.subarray(len);
            startupDone = true;
            // Auth OK + startup ReadyForQuery (triggers client to send LISTEN)
            sock.write(Buffer.concat([encodeAuthInt(0), encodeReadyForQuery()]));
          }
          while (buf.length >= 5) {
            const type = String.fromCharCode(buf[0]);
            const len = buf.readInt32BE(1);
            if (buf.length < 1 + len) return;
            const payload = buf.subarray(5, 1 + len);
            buf = buf.subarray(1 + len);
            if (type === "Q") {
              const sql = payload.toString("utf8").replace(/\0$/u, "");
              seenQueries.push(sql);
              releaseListenAck = () => {
                // Send fragmented CommandComplete + ReadyForQuery across multiple TCP chunks
                const ack = Buffer.concat([encodeCommandComplete("LISTEN"), encodeReadyForQuery()]);
                sock.write(ack.subarray(0, 3));
                setTimeout(() => sock.write(ack.subarray(3)), 10);
              };
            }
          }
        });
      });

      const client = new PgNotifyClient({
        connectionUrl: `postgresql://jiangkong_runtime:secret@127.0.0.1:${mock.port}/jiangkong?sslmode=disable`
      });

      try {
        const notifications: string[] = [];
        let ch1Reconnected = 0;
        let ch2Reconnected = 0;

        client.subscribe("ch_one", {
          onNotification: (msg) => notifications.push(msg),
          onReconnect: () => {
            ch1Reconnected += 1;
          }
        });

        await waitFor(() => seenQueries.length === 1);
        expect(seenQueries[0]).toBe('LISTEN "ch_one"');
        // Must NOT invoke onReconnect before PG acknowledges LISTEN with ReadyForQuery ('Z')!
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(ch1Reconnected).toBe(0);

        // Release LISTEN ack -> onReconnect fires now (closing initial lost-wakeup window!)
        releaseListenAck!();
        releaseListenAck = null;
        await waitFor(() => ch1Reconnected === 1);

        // Deliver a fragmented NotificationResponse across 3 chunks + verify buffer resets cleanly
        const notif = encodeNotification("ch_one", "payload_42");
        latestSocket!.write(notif.subarray(0, 2));
        await new Promise((resolve) => setTimeout(resolve, 10));
        latestSocket!.write(notif.subarray(2, 9));
        await new Promise((resolve) => setTimeout(resolve, 10));
        latestSocket!.write(notif.subarray(9));
        await waitFor(() => notifications.length === 1);
        expect(notifications).toEqual(["payload_42"]);

        // Late subscribe to a second channel -> onReconnect must also wait for its LISTEN ack
        client.subscribe("ch_two", {
          onNotification: () => undefined,
          onReconnect: () => {
            ch2Reconnected += 1;
          }
        });
        await waitFor(() => seenQueries.length === 2);
        expect(seenQueries[1]).toBe('LISTEN "ch_two"');
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(ch2Reconnected).toBe(0);

        releaseListenAck!();
        releaseListenAck = null;
        await waitFor(() => ch2Reconnected === 1);
        expect(ch1Reconnected).toBe(1);

        // Force disconnect -> reconnect must wait for post-LISTEN ReadyForQuery before firing onReconnect
        latestSocket!.destroy();
        await waitFor(() => connCount === 2 && seenQueries.length === 3, 4_000);
        expect(seenQueries[2]).toContain('LISTEN "ch_one"');
        expect(seenQueries[2]).toContain('LISTEN "ch_two"');
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(ch1Reconnected).toBe(1);
        expect(ch2Reconnected).toBe(1);

        releaseListenAck!();
        await waitFor(() => ch1Reconnected === 2 && ch2Reconnected === 2);
      } finally {
        client.stop();
        await mock.close();
      }
    });

    it("completes full SCRAM-SHA-256 handshake and verifies server signature", async () => {
      const password = "s3cr3t-password";
      const salt = Buffer.from("0123456789abcdef", "utf8");
      const iterations = 4096;
      let scramVerified = false;

      const mock = await startMockPgServer((sock) => {
        let stage: "startup" | "sasl_init" | "sasl_final" | "ready" = "startup";
        let buf = Buffer.alloc(0);
        let clientFirstBare = "";
        let serverFirst = "";

        sock.on("data", (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (stage === "startup") {
            if (buf.length < 4) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            buf = buf.subarray(len);
            stage = "sasl_init";
            sock.write(encodeAuthInt(10, Buffer.from("SCRAM-SHA-256\0\0", "utf8")));
            return;
          }
          while (buf.length >= 5) {
            const type = String.fromCharCode(buf[0]);
            const len = buf.readInt32BE(1);
            if (buf.length < 1 + len) return;
            const payload = buf.subarray(5, 1 + len);
            buf = buf.subarray(1 + len);

            if (stage === "sasl_init" && type === "p") {
              const mechEnd = payload.indexOf(0);
              const clientFirst = payload.subarray(mechEnd + 5).toString("utf8");
              clientFirstBare = clientFirst.replace(/^n,,/u, "");
              const clientNonce = clientFirstBare.split("r=")[1];
              serverFirst = `r=${clientNonce}serverSuffix99,s=${salt.toString("base64")},i=${iterations}`;
              stage = "sasl_final";
              sock.write(encodeAuthInt(11, Buffer.from(serverFirst, "utf8")));
            } else if (stage === "sasl_final" && type === "p") {
              const clientFinal = payload.toString("utf8");
              const withoutProof = clientFinal.replace(/,p=[^,]+$/u, "");
              const saltedPassword = pbkdf2Sync(password, salt, iterations, 32, "sha256");
              const serverKey = hmacSha256(saltedPassword, "Server Key");
              const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`;
              const serverSig = hmacSha256(serverKey, authMessage).toString("base64");
              stage = "ready";
              scramVerified = true;
              sock.write(
                Buffer.concat([
                  encodeAuthInt(12, Buffer.from(`v=${serverSig}`, "utf8")),
                  encodeAuthInt(0),
                  encodeReadyForQuery()
                ])
              );
            } else if (stage === "ready" && type === "Q") {
              sock.write(Buffer.concat([encodeCommandComplete("LISTEN"), encodeReadyForQuery()]));
            }
          }
        });
      });

      const client = new PgNotifyClient({
        connectionUrl: `postgresql://jiangkong_runtime:${password}@127.0.0.1:${mock.port}/jiangkong?sslmode=disable`
      });
      try {
        let listenAcked = false;
        client.subscribe("jg_duty_notification_outbox", {
          onNotification: () => undefined,
          onReconnect: () => {
            listenAcked = true;
          }
        });
        await waitFor(() => scramVerified && listenAcked);
        expect(client.isConnected()).toBe(true);
      } finally {
        client.stop();
        await mock.close();
      }
    });

    it.each([
      ["missing server nonce extension", "no_nonce_suffix"],
      ["invalid server signature", "bad_server_sig"],
      ["AuthenticationOk downgrade skipping SASLFinal", "skip_sasl_final"]
    ] as const)("fails closed during SCRAM-SHA-256 on %s", async (_label, mode) => {
      let closedCount = 0;
      const mock = await startMockPgServer((sock) => {
        let stage: "startup" | "sasl_init" | "sasl_final" = "startup";
        let buf = Buffer.alloc(0);
        sock.on("close", () => {
          closedCount += 1;
        });
        sock.on("data", (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (stage === "startup") {
            if (buf.length < 4) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            buf = buf.subarray(len);
            stage = "sasl_init";
            sock.write(encodeAuthInt(10, Buffer.from("SCRAM-SHA-256\0\0", "utf8")));
            return;
          }
          while (buf.length >= 5) {
            const len = buf.readInt32BE(1);
            if (buf.length < 1 + len) return;
            const payload = buf.subarray(5, 1 + len);
            buf = buf.subarray(1 + len);
            if (stage === "sasl_init") {
              const mechEnd = payload.indexOf(0);
              const clientNonce = payload
                .subarray(mechEnd + 5)
                .toString("utf8")
                .split("r=")[1];
              if (mode === "no_nonce_suffix") {
                // Server echoes exact clientNonce without extending it
                sock.write(
                  encodeAuthInt(
                    11,
                    Buffer.from(`r=${clientNonce},s=MTIzNA==,i=4096`, "utf8")
                  )
                );
              } else {
                stage = "sasl_final";
                sock.write(
                  encodeAuthInt(
                    11,
                    Buffer.from(`r=${clientNonce}srv,s=MTIzNA==,i=4096`, "utf8")
                  )
                );
              }
            } else if (stage === "sasl_final") {
              if (mode === "bad_server_sig") {
                sock.write(encodeAuthInt(12, Buffer.from(`v=${Buffer.alloc(32, 7).toString("base64")}`, "utf8")));
              } else if (mode === "skip_sasl_final") {
                // Hostile server skips AuthenticationSASLFinal and sends AuthenticationOk + ReadyForQuery directly
                sock.write(Buffer.concat([encodeAuthInt(0), encodeReadyForQuery()]));
              }
            }
          }
        });
      });

      const client = new PgNotifyClient({
        connectionUrl: `postgresql://jiangkong_runtime:pw@127.0.0.1:${mock.port}/jiangkong?sslmode=disable`
      });
      try {
        client.subscribe("jg_duty_notification_outbox", { onNotification: () => undefined });
        await waitFor(() => closedCount >= 1);
        expect(client.isConnected()).toBe(false);
      } finally {
        client.stop();
        await mock.close();
      }
    });

    it("prefers non-localized 'V' severity over localized 'S' in ErrorResponse and disconnects on FATAL", async () => {
      let latestSocket: Socket | null = null;
      let closedAfterFatal = false;
      const warn = jest.fn();

      const mock = await startMockPgServer((sock) => {
        latestSocket = sock;
        let startupDone = false;
        let buf = Buffer.alloc(0);
        sock.on("close", () => {
          closedAfterFatal = true;
        });
        sock.on("data", (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (!startupDone) {
            if (buf.length < 4) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            buf = buf.subarray(len);
            startupDone = true;
            sock.write(Buffer.concat([encodeAuthInt(0), encodeReadyForQuery()]));
            return;
          }
          while (buf.length >= 5) {
            const type = String.fromCharCode(buf[0]);
            const len = buf.readInt32BE(1);
            if (buf.length < 1 + len) return;
            buf = buf.subarray(1 + len);
            if (type === "Q") {
              sock.write(Buffer.concat([encodeCommandComplete("LISTEN"), encodeReadyForQuery()]));
            }
          }
        });
      });

      const client = new PgNotifyClient({
        connectionUrl: `postgresql://jiangkong_runtime:pw@127.0.0.1:${mock.port}/jiangkong?sslmode=disable`,
        logger: { warn, debug: jest.fn() }
      });
      try {
        let listenAcked = false;
        client.subscribe("jg_duty_notification_outbox", {
          onNotification: () => undefined,
          onReconnect: () => {
            listenAcked = true;
          }
        });
        await waitFor(() => listenAcked);

        // Localized 'S' precedes non-localized 'V' on wire — client must still recognize FATAL and disconnect
        latestSocket!.write(
          encodeErrorResponse([
            ["S", "致命错误"],
            ["V", "FATAL"],
            ["M", "terminating connection due to administrator command"]
          ])
        );
        await waitFor(() => closedAfterFatal);
        expect(client.isConnected()).toBe(false);
        expect(warn).toHaveBeenCalled();
      } finally {
        client.stop();
        await mock.close();
      }
    });
  });
});
