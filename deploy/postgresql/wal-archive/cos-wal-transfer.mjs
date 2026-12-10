#!/usr/bin/env node
/**
 * 建工智管 · PostgreSQL 16 WAL 私有 COS 传输器（Issue #664 / Wave 3B）
 *
 * 零外部依赖（仅用 Node 20 内置 crypto / fs / stream / fetch）：
 *   - COS V5 规范签名：对 host / content-length / content-md5 / content-type /
 *     x-cos-meta-sha256 / x-cos-server-side-encryption 执行严格 ASCII 码点排序
 *     （禁用 localeCompare）+ RFC 3986 值编码 + 原始 ';' 分隔符，确保线上零 403/400。
 *   - 幂等防覆盖上传 (upload)：
 *       1) 先发预检 HEAD（404 正常继续）：若远程段已存在且 length/ETag/SHA256/AES256
 *          与本地完全一致则幂等返回成功；若存在任何差异则立即失败关闭（绝不覆盖已有差异段）。
 *       2) PUT 携带 Content-MD5、x-cos-meta-sha256 与 x-cos-server-side-encryption: AES256，
 *          上传后复核本地文件未变更，再执行轻量 HEAD 严格核对 length、必选 ETag (MD5)、
 *          x-cos-meta-sha256 与 AES256（缺 ETag 或不一致即失败关闭）。
 *   - 原子防覆盖下载 (download)：流式落盘至临时文件并严格校验 x-cos-meta-sha256，
 *     使用 link()+unlink() 原子落位绝不覆盖已有目标；HTTP 404 时以约定退出码 44 返回，
 *     供 restore-wal-from-cos.sh 按 PG PITR 协议干净退出 exit 1。
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, lstat, readFile, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

export const WAL_NOT_FOUND_EXIT_CODE = 44;

const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const BUCKET_PATTERN = /^([a-z0-9]|[a-z0-9][a-z0-9-]{0,48}[a-z0-9])-([1-9]\d*)$/u;
const REGION_PATTERN = /^[a-z]{2,}-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const OBJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,1023}$/u;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_WAL_SEGMENT_BYTES = 128 * 1024 * 1024;

function asciiCompare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function encodeCosUriPart(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function validateWalCosConfig(input) {
  const config = {
    bucket: input?.bucket,
    region: input?.region,
    secretId: input?.secretId,
    secretKey: input?.secretKey
  };
  if (typeof config.bucket !== "string" || !BUCKET_PATTERN.test(config.bucket)) {
    throw new Error("invalid COS bucket format");
  }
  if (typeof config.region !== "string" || !REGION_PATTERN.test(config.region)) {
    throw new Error("invalid COS region format");
  }
  if (typeof config.secretId !== "string" || config.secretId.length < 16) {
    throw new Error("COS secret id is missing or too short");
  }
  if (typeof config.secretKey !== "string" || config.secretKey.length < 16) {
    throw new Error("COS secret key is missing or too short");
  }
  return config;
}

export function validateObjectKey(objectKey) {
  if (typeof objectKey !== "string" || !OBJECT_KEY_PATTERN.test(objectKey)) {
    throw new Error("invalid COS object key format");
  }
  const segments = objectKey.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("invalid COS object key path");
  }
  return objectKey;
}

export async function loadWalEnvFile(envFile) {
  if (typeof envFile !== "string" || !isAbsolute(envFile)) {
    throw new Error("WAL environment file must use an absolute path");
  }
  const info = await lstat(envFile);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error("WAL environment file must be a regular non-symlink file");
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error("WAL environment file must not grant group or other permissions");
  }

  const allowedKeys = new Set([
    "DB_BACKUP_COS_SECRET_ID",
    "DB_BACKUP_COS_SECRET_KEY",
    "DB_BACKUP_COS_BUCKET",
    "DB_BACKUP_COS_REGION",
    "DB_BACKUP_COS_PREFIX",
    "DB_BACKUP_LOCAL_RETENTION_DAYS",
    "WAL_ARCHIVE_COS_SECRET_ID",
    "WAL_ARCHIVE_COS_SECRET_KEY",
    "WAL_ARCHIVE_COS_BUCKET",
    "WAL_ARCHIVE_COS_REGION",
    "WAL_ARCHIVE_PREFIX",
    "WAL_ARCHIVE_HOST_TAG",
    "WAL_ARCHIVE_TIMEOUT_SEC"
  ]);

  const values = {};
  const lines = (await readFile(envFile, "utf8")).split(/\r?\n/u);
  for (const rawLine of lines) {
    if (rawLine === "" || rawLine.startsWith("#")) continue;
    const line = rawLine.startsWith("export ") ? rawLine.slice(7) : rawLine;
    const sep = line.indexOf("=");
    if (sep <= 0) throw new Error("WAL environment file contains an invalid line");
    const key = line.slice(0, sep);
    if (!allowedKeys.has(key)) {
      throw new Error(`WAL environment file contains unsupported key: ${key}`);
    }
    if (Object.hasOwn(values, key)) {
      throw new Error(`WAL environment file contains duplicate key: ${key}`);
    }
    let value = line.slice(sep + 1);
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      if (value.length < 2 || value.at(-1) !== quote) {
        throw new Error(`WAL environment file contains invalid quotes for ${key}`);
      }
      value = value.slice(1, -1);
    }
    if (!value) throw new Error(`WAL environment file contains an empty value for ${key}`);
    values[key] = value;
  }
  return values;
}

export function createCosAuthorization({
  method,
  canonicalPath,
  host,
  headers = {},
  queryParams = {},
  secretId,
  secretKey,
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  const keyTime = `${nowSeconds};${nowSeconds + 600}`;

  const normalizedHeaders = new Map();
  normalizedHeaders.set("host", String(host).trim());
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined || rawValue === null) continue;
    const key = rawKey.toLowerCase().trim();
    if (!key) continue;
    normalizedHeaders.set(key, String(rawValue).trim());
  }
  const sortedHeaderKeys = [...normalizedHeaders.keys()].sort(asciiCompare);
  const headerList = sortedHeaderKeys.join(";");
  const httpHeaders = sortedHeaderKeys
    .map((key) => `${encodeCosUriPart(key)}=${encodeCosUriPart(normalizedHeaders.get(key))}`)
    .join("&");

  const normalizedParams = new Map();
  for (const [rawKey, rawValue] of Object.entries(queryParams)) {
    if (rawValue === undefined || rawValue === null) continue;
    const key = rawKey.toLowerCase();
    normalizedParams.set(key, String(rawValue));
  }
  const sortedParamKeys = [...normalizedParams.keys()].sort(asciiCompare);
  const urlParamList = sortedParamKeys.join(";");
  const httpParameters = sortedParamKeys
    .map((key) => `${encodeCosUriPart(key)}=${encodeCosUriPart(normalizedParams.get(key))}`)
    .join("&");

  const httpString = [
    method.toLowerCase(),
    canonicalPath,
    httpParameters,
    httpHeaders,
    ""
  ].join("\n");
  const stringToSign = [
    "sha1",
    keyTime,
    createHash("sha1").update(httpString).digest("hex"),
    ""
  ].join("\n");
  const signKey = createHmac("sha1", secretKey).update(keyTime).digest("hex");
  const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");

  return [
    "q-sign-algorithm=sha1",
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    `q-url-param-list=${urlParamList}`,
    `q-signature=${signature}`
  ].join("&");
}

async function computeFileDigests(filePath) {
  const sha256 = createHash("sha256");
  const md5 = createHash("md5");
  for await (const chunk of createReadStream(filePath)) {
    sha256.update(chunk);
    md5.update(chunk);
  }
  const md5Buffer = md5.digest();
  return {
    sha256: sha256.digest("hex"),
    md5Base64: md5Buffer.toString("base64"),
    md5Hex: md5Buffer.toString("hex")
  };
}

function requestTarget(config, objectKey) {
  const validated = validateWalCosConfig(config);
  const safeObjectKey = validateObjectKey(objectKey);
  const host = `${validated.bucket}.cos.${validated.region}.myqcloud.com`;
  const canonicalPath = `/${safeObjectKey}`;
  const encodedPath = `/${safeObjectKey.split("/").map(encodeCosUriPart).join("/")}`;
  return {
    config: validated,
    host,
    canonicalPath,
    url: `https://${host}${encodedPath}`
  };
}

async function drainOrCancelBody(response) {
  try {
    await response?.body?.cancel();
  } catch {
    // ignore cancel errors on already-closed streams
  }
}

async function cosFetch({
  target,
  method,
  headers = {},
  body,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  nowSeconds,
  allowNotFound = false
}) {
  const signedHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) {
      signedHeaders[key.toLowerCase()] = String(value);
    }
  }

  let response;
  try {
    response = await fetchImpl(target.url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: createCosAuthorization({
          method,
          canonicalPath: target.canonicalPath,
          host: target.host,
          headers: signedHeaders,
          secretId: target.config.secretId,
          secretKey: target.config.secretKey,
          nowSeconds
        }),
        Host: target.host,
        ...signedHeaders
      },
      body,
      ...(body ? { duplex: "half" } : {})
    });
  } catch {
    if (body && typeof body.destroy === "function") {
      body.destroy();
    }
    throw new Error(`COS ${method} transport error or timeout (${timeoutMs}ms)`);
  }

  if (allowNotFound && response.status === 404) {
    await drainOrCancelBody(response);
    return response;
  }
  if (!response.ok) {
    const requestId = response.headers.get("x-cos-request-id") || "unavailable";
    await drainOrCancelBody(response);
    throw new Error(`COS ${method} failed with HTTP ${response.status} (request ${requestId})`);
  }
  return response;
}

function inspectRemoteWalHead(head, { expectedSize, expectedSha256, expectedMd5Hex }) {
  const remoteLength = Number(head.headers.get("content-length"));
  const remoteSha256 = head.headers.get("x-cos-meta-sha256");
  const remoteEncryption = head.headers.get("x-cos-server-side-encryption");
  const rawEtag = head.headers.get("etag");
  const normalizedEtag = rawEtag ? rawEtag.replaceAll('"', "").trim().toLowerCase() : "";

  const lengthMatches = remoteLength === expectedSize;
  const sha256Matches = remoteSha256 === expectedSha256;
  const encryptionMatches = remoteEncryption === "AES256";
  const etagMatches = Boolean(normalizedEtag) && normalizedEtag === expectedMd5Hex;

  return {
    ok: lengthMatches && sha256Matches && encryptionMatches && etagMatches,
    remoteLength,
    remoteSha256,
    remoteEncryption,
    normalizedEtag,
    lengthMatches,
    sha256Matches,
    encryptionMatches,
    etagMatches
  };
}

export async function uploadWalSegment({
  config,
  file,
  objectKey,
  expectedSha256,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  nowSeconds
}) {
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw new Error("expected SHA-256 is invalid");
  }
  const target = requestTarget(config, objectKey);
  const before = await stat(file);
  if (!before.isFile() || before.size <= 0) {
    throw new Error("WAL file is missing or empty");
  }
  if (before.size > MAX_WAL_SEGMENT_BYTES) {
    throw new Error(`WAL file exceeds safety ceiling of ${MAX_WAL_SEGMENT_BYTES} bytes`);
  }

  const digests = await computeFileDigests(file);
  if (digests.sha256 !== expectedSha256) {
    throw new Error("local WAL SHA-256 does not match expected digest");
  }

  // Pre-upload HEAD: idempotent re-archive if identical, fail closed if differing segment already exists
  const preHead = await cosFetch({
    target,
    method: "HEAD",
    timeoutMs,
    fetchImpl,
    nowSeconds,
    allowNotFound: true
  });
  await drainOrCancelBody(preHead);

  if (preHead.status === 200) {
    const check = inspectRemoteWalHead(preHead, {
      expectedSize: before.size,
      expectedSha256,
      expectedMd5Hex: digests.md5Hex
    });
    if (check.ok) {
      return {
        bucket: target.config.bucket,
        region: target.config.region,
        objectKey: validateObjectKey(objectKey),
        size: before.size,
        sha256: expectedSha256,
        encryption: check.remoteEncryption,
        etag: check.normalizedEtag,
        idempotentHit: true,
        requestId: preHead.headers.get("x-cos-request-id") || "unavailable"
      };
    }
    throw new Error(
      "existing remote WAL segment conflicts with local segment (size, ETag, SHA-256, or AES256 mismatch); refusing to overwrite"
    );
  }

  const uploadStream = createReadStream(file);
  let putResponse;
  try {
    putResponse = await cosFetch({
      target,
      method: "PUT",
      timeoutMs,
      headers: {
        "content-length": String(before.size),
        "content-md5": digests.md5Base64,
        "content-type": "application/octet-stream",
        "x-cos-meta-sha256": expectedSha256,
        "x-cos-server-side-encryption": "AES256"
      },
      body: uploadStream,
      fetchImpl,
      nowSeconds
    });
    await drainOrCancelBody(putResponse);
  } catch (error) {
    uploadStream.destroy();
    throw error;
  }

  const after = await stat(file);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new Error("local WAL file changed while it was being uploaded");
  }

  // Post-upload HEAD verification: mandatory length, ETag (MD5), x-cos-meta-sha256, and AES256
  const head = await cosFetch({
    target,
    method: "HEAD",
    timeoutMs,
    fetchImpl,
    nowSeconds
  });
  await drainOrCancelBody(head);

  const verified = inspectRemoteWalHead(head, {
    expectedSize: before.size,
    expectedSha256,
    expectedMd5Hex: digests.md5Hex
  });
  if (!verified.lengthMatches || !verified.sha256Matches || !verified.encryptionMatches) {
    throw new Error(
      "remote WAL HEAD verification failed: size, SHA-256 metadata, or AES256 mismatch"
    );
  }
  if (!verified.etagMatches) {
    throw new Error("remote WAL HEAD verification failed: missing or mismatched ETag MD5");
  }

  return {
    bucket: target.config.bucket,
    region: target.config.region,
    objectKey: validateObjectKey(objectKey),
    size: before.size,
    sha256: expectedSha256,
    encryption: verified.remoteEncryption,
    etag: verified.normalizedEtag,
    idempotentHit: false,
    requestId: head.headers.get("x-cos-request-id") || "unavailable"
  };
}

export async function downloadWalSegment({
  config,
  destination,
  objectKey,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  nowSeconds
}) {
  const parent = await stat(dirname(destination));
  if (!parent.isDirectory()) {
    throw new Error("WAL restore destination parent directory does not exist");
  }
  try {
    await lstat(destination);
    throw new Error("WAL restore destination already exists");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const target = requestTarget(config, objectKey);
  const response = await cosFetch({
    target,
    method: "GET",
    timeoutMs,
    fetchImpl,
    nowSeconds,
    allowNotFound: true
  });

  if (response.status === 404) {
    return { found: false, objectKey: validateObjectKey(objectKey) };
  }

  const expectedSha256 = response.headers.get("x-cos-meta-sha256");
  if (!expectedSha256 || !SHA256_PATTERN.test(expectedSha256)) {
    await drainOrCancelBody(response);
    throw new Error("remote WAL object is missing valid x-cos-meta-sha256 header");
  }
  if (!response.body) {
    throw new Error("COS GET response body is missing");
  }

  const tempPath = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      createWriteStream(tempPath, { flags: "wx", mode: 0o600 })
    );
    const digests = await computeFileDigests(tempPath);
    const info = await stat(tempPath);
    if (info.size <= 0 || digests.sha256 !== expectedSha256) {
      throw new Error("downloaded WAL segment SHA-256 mismatch");
    }
    // Atomic non-overwriting placement (EEXIST if target appeared concurrently)
    await link(tempPath, destination);
    await unlink(tempPath);
    return {
      found: true,
      bucket: target.config.bucket,
      region: target.config.region,
      objectKey: validateObjectKey(objectKey),
      destination,
      size: info.size,
      sha256: digests.sha256
    };
  } catch (error) {
    await drainOrCancelBody(response);
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

function parseArgs(argv) {
  const [action, ...rest] = argv;
  if (action !== "upload" && action !== "download") {
    throw new Error(
      "usage: cos-wal-transfer.mjs <upload|download> --file PATH --object-key KEY [--sha256 HASH] [--env-file PATH] [--timeout-ms MS]"
    );
  }
  const values = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!flag?.startsWith("--") || value === undefined) {
      throw new Error("invalid command arguments");
    }
    if (
      flag !== "--file" &&
      flag !== "--object-key" &&
      flag !== "--sha256" &&
      flag !== "--env-file" &&
      flag !== "--timeout-ms"
    ) {
      throw new Error(`unsupported argument ${flag}`);
    }
    if (values[flag]) throw new Error(`duplicate argument ${flag}`);
    values[flag] = value;
  }
  if (!values["--file"] || !values["--object-key"]) {
    throw new Error("--file and --object-key are required");
  }
  if (action === "upload" && !values["--sha256"]) {
    throw new Error("--sha256 is required for upload");
  }
  const timeoutMs = values["--timeout-ms"] ? Number(values["--timeout-ms"]) : DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
    throw new Error("--timeout-ms must be an integer between 1000 and 120000");
  }
  return {
    action,
    file: values["--file"],
    objectKey: values["--object-key"],
    expectedSha256: values["--sha256"],
    envFile: values["--env-file"],
    timeoutMs
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fileEnv = args.envFile ? await loadWalEnvFile(args.envFile) : {};
  // Process env overrides env file for explicit runtime overrides
  const env = { ...fileEnv, ...process.env };
  const config = validateWalCosConfig({
    bucket: env.WAL_ARCHIVE_COS_BUCKET || env.DB_BACKUP_COS_BUCKET,
    region: env.WAL_ARCHIVE_COS_REGION || env.DB_BACKUP_COS_REGION,
    secretId: env.WAL_ARCHIVE_COS_SECRET_ID || env.DB_BACKUP_COS_SECRET_ID,
    secretKey: env.WAL_ARCHIVE_COS_SECRET_KEY || env.DB_BACKUP_COS_SECRET_KEY
  });

  if (args.action === "upload") {
    const result = await uploadWalSegment({
      config,
      file: args.file,
      objectKey: args.objectKey,
      expectedSha256: args.expectedSha256,
      timeoutMs: args.timeoutMs
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  const result = await downloadWalSegment({
    config,
    destination: args.file,
    objectKey: args.objectKey,
    timeoutMs: args.timeoutMs
  });
  if (!result.found) {
    process.exitCode = WAL_NOT_FOUND_EXIT_CODE;
    return;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(
      `COS WAL transfer failed: ${error instanceof Error ? error.message : "unknown error"}\n`
    );
    process.exitCode = 1;
  });
}
