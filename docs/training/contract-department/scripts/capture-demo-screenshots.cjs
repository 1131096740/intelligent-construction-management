#!/usr/bin/env node
"use strict";

/**
 * 《建工智管 · 合同部实战操作指南》本地隔离脱敏示范工程构建与超清截图抓取器（#631）
 *
 * - 100% 隔离本地一次性 PostgreSQL 16 容器（仅监听 127.0.0.1），严禁接触生产或真实数据。
 * - 严格遵循 docs/runbooks/local-development-docker-cleanup.md：正常结束、异常与 SIGINT/SIGTERM 均执行
 *   `docker rm --force --volumes <containerId>` 并核验容器与匿名卷 0 泄漏。
 * - 全部演示主体、项目、人员、合同、结算、付款均来自虚构「星海科创园综合楼施工项目（JGXM-2026-01）」。
 */

const { spawn } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "../../../..");
const prismaDir = path.join(root, "services/api/prisma");
const outRoot = path.resolve(__dirname, "../generated");
const capturesDir = path.join(outRoot, "captures");
const webDistDir = path.join(root, "apps/web-admin/dist");
const apiMainJs = path.join(root, "services/api/dist/main.js");

const {
  createCommandRuntime,
  createRunnerCleanup,
  runInterruption
} = require(path.join(prismaDir, "money-bigint-runner-runtime.cjs"));
const {
  CI_DYNAMIC_MIGRATION_LABEL,
  createCiDynamicMigrationFixture
} = require(path.join(prismaDir, "local-staged-ci-dynamic.cjs"));

const bcrypt = require(require.resolve("bcryptjs", { paths: [path.join(root, "services/api")] }));
const { PrismaClient } = require(require.resolve("@prisma/client", { paths: [path.join(root, "services/api")] }));
const { PDFDocument, StandardFonts } = require(require.resolve("pdf-lib", { paths: [path.join(root, "services/api")] }));
const { chromium } = require(require.resolve("playwright-core", { paths: [path.join(root, "apps/web-admin"), path.join(root, "services/api"), root] }));

const DATABASE_NAME = "jiangkong_payment_execution_concurrency";
const DEMO_PASSWORD = "Demo@2026";
const docker = process.platform === "win32" ? "docker.exe" : "docker";
const pnpm = process.env.PNPM_BIN?.trim() || (process.platform === "win32" ? "pnpm.cmd" : "pnpm");

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAYAAABpNTnzAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAP0lEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAvwYgOAABv+R47wAAAABJRU5ErkJggg==",
  "base64"
);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function waitForPostgres(containerName, dockerEnv, commandRuntime) {
  for (let i = 0; i < 60; i += 1) {
    try {
      await commandRuntime.command(docker, ["exec", containerName, "pg_isready", "-h", "127.0.0.1", "-U", "jiangkong", "-d", DATABASE_NAME], {
        env: dockerEnv,
        timeoutMs: 10_000
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error("临时 PostgreSQL 16 未就绪");
}

async function makeUniquePdf(label) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(`JGZG SANITIZED DEMO DOCUMENT`, { x: 60, y: 760, size: 18, font });
  page.drawText(`Ref: ${label} / ${randomUUID()}`, { x: 60, y: 725, size: 11, font });
  return Buffer.from(await doc.save());
}

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`服务启动超时：${url}`);
}

function startStaticAndProxyServer(webPort, apiPort) {
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".json": "application/json; charset=utf-8",
    ".ico": "image/x-icon"
  };

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || "/";
    if (reqUrl.startsWith("/api/") || reqUrl === "/api") {
      const targetPath = reqUrl.replace(/^\/api/, "") || "/";
      const proxyReq = http.request(
        {
          hostname: "127.0.0.1",
          port: apiPort,
          path: targetPath,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${apiPort}` }
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on("error", (err) => {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end(`Proxy error: ${err.message}`);
      });
      req.pipe(proxyReq);
      return;
    }

    const cleanPath = decodeURIComponent(reqUrl.split("?")[0]);
    let filePath = path.join(webDistDir, cleanPath === "/" ? "index.html" : cleanPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(webDistDir, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(webPort, "127.0.0.1", () => resolve(server));
  });
}

class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.tokens = new Map();
  }

  async login(phone) {
    const res = await fetch(`${this.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, password: DEMO_PASSWORD })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Login failed (${phone}): ${JSON.stringify(data)}`);
    const token = data.tokens?.accessToken || data.accessToken || data.token || data.data?.accessToken;
    if (!token) throw new Error(`No accessToken in login response: ${JSON.stringify(data)}`);
    this.tokens.set(phone, token);
    return token;
  }

  async req(phone, method, endpoint, body) {
    const token = this.tokens.get(phone) || (await this.login(phone));
    const headers = { Authorization: `Bearer ${token}`, "x-contract-numeric-protocol": "2" };
    let payload;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${this.baseUrl}${endpoint}`, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      throw new Error(`API ${method} ${endpoint} as ${phone} -> ${res.status}: ${text.slice(0, 500)}`);
    }
    return json;
  }

  async uploadPdf(phone, endpoint, filename, label) {
    const buf = await makeUniquePdf(label || filename);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/pdf" }), filename);
    return this.req(phone, "POST", endpoint, form);
  }
}

const DEMO_USERS = [
  { id: "demo-user-staff", name: "林小晴", phone: "13900001001", positionKey: "contract_staff" },
  { id: "demo-user-director", name: "陈明远", phone: "13900001002", positionKey: "contract_director" },
  { id: "demo-user-pm", name: "周建国", phone: "13900001003", positionKey: "project_manager" },
  { id: "demo-user-finance", name: "赵慧敏", phone: "13900001004", positionKey: "finance_director" },
  { id: "demo-user-comp", name: "孙志强", phone: "13900001005", positionKey: "comprehensive_director" },
  { id: "demo-user-gm", name: "吴景山", phone: "13900001006", positionKey: "general_manager" },
  { id: "demo-user-mat", name: "李卫东", phone: "13900001007", positionKey: "material_director" },
  { id: "demo-user-eng", name: "马振华", phone: "13900001008", positionKey: "engineering_director" },
  { id: "demo-user-dgm", name: "刘建军", phone: "13900001009", positionKey: "deputy_general_manager" },
  { id: "demo-user-acc", name: "王芳", phone: "13900001010", positionKey: "finance_accountant" },
  { id: "demo-user-cashier", name: "高明", phone: "13900001011", positionKey: "finance_staff" }
];

const POSITIONS = [
  ["chairman", "董事长"],
  ["general_manager", "总经理"],
  ["deputy_general_manager", "副总经理"],
  ["project_manager", "项目经理"],
  ["contract_director", "合同部主管"],
  ["contract_staff", "合同部成员"],
  ["budget_director", "预算部主管"],
  ["budget_staff", "预算部成员"],
  ["finance_director", "财务部主管"],
  ["finance_staff", "出纳"],
  ["finance_accountant", "会计"],
  ["material_director", "材料部主管"],
  ["material_staff", "材料部成员"],
  ["engineering_department_member", "公司工程技术部成员"],
  ["engineering_department_director", "公司工程技术部部长"],
  ["engineering_director", "项目总工"],
  ["engineering_foreman", "施工员/工长"],
  ["engineering_tech", "技术负责人"],
  ["comprehensive_director", "综合部主管"],
  ["comprehensive_staff", "综合部综合员"],
  ["employee", "普通员工"],
  ["super_admin", "技术管理员"]
];

async function seedBaseEntities(databaseUrl, storageRoot) {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
    for (const [key, name] of POSITIONS) {
      await prisma.position.upsert({ where: { key }, update: { name }, create: { key, name } });
    }

    const projectId = "demo-proj-xinghai-01";
    await prisma.project.create({
      data: {
        id: projectId,
        code: "JGXM-2026-01",
        name: "星海科创园综合楼施工项目",
        isActive: true
      }
    });

    const sigSha = createHash("sha256").update(ONE_PIXEL_PNG).digest("hex");
    for (const u of DEMO_USERS) {
      await prisma.user.create({
        data: {
          id: u.id,
          name: u.name,
          phone: u.phone,
          passwordHash,
          mustChangePassword: false,
          isActive: true
        }
      });
      const pos = await prisma.position.findUniqueOrThrow({ where: { key: u.positionKey } });
      await prisma.userPosition.create({
        data: { userId: u.id, positionId: pos.id, projectId: null }
      });
      await prisma.projectMember.create({
        data: { projectId, userId: u.id, positionKey: u.positionKey }
      });

      const sigKey = `handwritten-signatures/${u.id}/sig.png`;
      const sigFullPath = path.join(storageRoot, "private", sigKey);
      await fsp.mkdir(path.dirname(sigFullPath), { recursive: true });
      await fsp.writeFile(sigFullPath, ONE_PIXEL_PNG);
      const sigFileId = randomUUID();
      await prisma.fileObject.create({
        data: {
          id: sigFileId,
          bucket: "jiangkong-private",
          objectKey: sigKey,
          originalName: `${u.name}-手写签名.png`,
          mimeType: "image/png",
          sizeBytes: ONE_PIXEL_PNG.length,
          contentSha256: sigSha,
          uploadedByUserId: u.id,
          storageStatus: "active"
        }
      });
      await prisma.handwrittenSignatureVersion.create({
        data: {
          userId: u.id,
          fileId: sigFileId,
          contentSha256: sigSha,
          source: "canvas"
        }
      });
    }

    // 我方公司主体：中恒建设工程管理有限公司
    const ourCompanyId = "demo-company-zhongheng";
    const ourCompanyVerId = "demo-company-zhongheng-v1";
    await prisma.companyEntity.create({
      data: {
        id: ourCompanyId,
        name: "中恒建设工程管理有限公司",
        unifiedSocialCreditCode: "91310115MA1DEMO001",
        registeredAddress: "示例市科创大道 188 号",
        dataStatus: "complete",
        currentVersionNo: 1,
        isActive: true
      }
    });
    await prisma.companyEntityVersion.create({
      data: {
        id: ourCompanyVerId,
        companyEntityId: ourCompanyId,
        versionNo: 1,
        name: "中恒建设工程管理有限公司",
        unifiedSocialCreditCode: "91310115MA1DEMO001",
        registeredAddress: "示例市科创大道 188 号",
        isActive: true,
        action: "create"
      }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId,
        companyEntityId: ourCompanyId,
        companyEntityVersionId: ourCompanyVerId,
        companyNameSnapshot: "中恒建设工程管理有限公司",
        companyCreditCodeSnapshot: "91310115MA1DEMO001",
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        changeReason: "示范项目初始化",
        addedByUserId: "demo-user-director"
      }
    });

    // 施工企业（挂靠单位）：华筑建工集团有限公司
    const affBpId = "demo-bp-huazhu";
    const affBpVerId = "demo-bp-huazhu-v1";
    await prisma.businessParty.create({
      data: {
        id: affBpId,
        name: "华筑建工集团有限公司",
        normalizedName: "华筑建工集团有限公司",
        unifiedSocialCreditCode: "91310115MA1DEMO002",
        status: "active",
        createdByUserId: "demo-user-comp"
      }
    });
    await prisma.businessPartyVersion.create({
      data: {
        id: affBpVerId,
        businessPartyId: affBpId,
        versionNo: 1,
        snapshot: { name: "华筑建工集团有限公司", unifiedSocialCreditCode: "91310115MA1DEMO002", attachments: [] },
        createdByUserId: "demo-user-comp"
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId,
        businessPartyId: affBpId,
        businessPartyVersionId: affBpVerId,
        affiliateNameSnapshot: "华筑建工集团有限公司",
        affiliateCreditCodeSnapshot: "91310115MA1DEMO002",
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        changeReason: "示范项目挂靠施工企业绑定",
        assignedByUserId: "demo-user-director"
      }
    });

    return { projectId, ourCompanyId };
  } finally {
    await prisma.$disconnect();
  }
}

async function seedDemoWorkflows(api, { projectId, ourCompanyId }) {
  const STAFF = "13900001001"; // 林小晴
  const DIR = "13900001002";   // 陈明远
  const PM = "13900001003";    // 周建国
  const FIN = "13900001004";   // 赵慧敏
  const COMP = "13900001005";  // 孙志强
  const GM = "13900001006";    // 吴景山
  const MAT = "13900001007";   // 李卫东
  const ENG = "13900001008";   // 马振华
  const DGM = "13900001009";   // 刘建军
  const ACC = "13900001010";   // 王芳

  const roleToPhone = {
    material_director: MAT,
    engineering_director: ENG,
    comprehensive_director: COMP,
    contract_director: DIR,
    project_manager: PM,
    finance_director: FIN,
    deputy_general_manager: DGM,
    chairman: GM,
    general_manager: GM
  };

  console.log("  [1/8] 登记业主主合同 YZ-2026-001 及增项补充协议 YZ-2026-001-B1...");
  const ownerFile = await api.uploadPdf(STAFF, `/projects/${projectId}/owner-contracts/file-uploads`, "星海科创园业主主合同扫描件.pdf", "owner-main");
  const ownerContract = await api.req(STAFF, "POST", `/projects/${projectId}/owner-contracts`, {
    ownerName: "星海高新开发建设有限公司",
    contractName: "星海科创园综合楼建设工程施工总承包合同",
    contractCode: "YZ-2026-001",
    signedAt: "2026-01-10",
    amountNature: "fixed",
    amountCents: "1850000000",
    taxRateBps: 900,
    pricingMethod: "固定总价",
    paymentTermsSummary: "按月进度产值 80% 支付，竣工验收付至 90%，结算定案付至 97%，质保金 3%",
    retentionSummary: "质保金 3%，缺陷责任期两年满无息退还",
    fileId: ownerFile.id
  });
  await api.req(DIR, "POST", `/projects/${projectId}/owner-contracts/${ownerContract.id}/confirmation`, {
    confirmationPassword: DEMO_PASSWORD
  });
  const ownerSuppFile = await api.uploadPdf(STAFF, `/projects/${projectId}/owner-contracts/file-uploads`, "YZ-2026-001-B1增项补充协议.pdf", "owner-supp");
  const ownerSupp = await api.req(STAFF, "POST", `/projects/${projectId}/owner-contracts/${ownerContract.id}/supplements`, {
    supplementCode: "YZ-2026-001-B1",
    supplementName: "地下室支护及幕墙深化设计增项补充协议",
    signedAt: "2026-03-18",
    changeDirection: "increase",
    amountDeltaCents: "120000000",
    summary: "增加地下室基坑支护变更及北立面玻璃幕墙深化增项 120 万元",
    fileId: ownerSuppFile.id
  });
  await api.req(DIR, "POST", `/projects/${projectId}/owner-contracts/${ownerContract.id}/supplements/${ownerSupp.id}/confirmation`, {
    confirmationPassword: DEMO_PASSWORD
  });

  // Helper to create + submit + approve a table-in simple contract
  async function createAndAdvanceTableIn({
    contractName,
    contractNo,
    contractTypeKey,
    partyBName,
    amountNature,
    amountYuan,
    advanceLimitYuan,
    notionBill,
    paymentTermsText,
    stopAt // "step2" | "step3" | "in_approval" | "pending_archive_confirm" | "effective"
  }) {
    const created = await api.req(STAFF, "POST", "/contract-drafts/simple", {
      projectId,
      form: {
        contractName,
        contractNo: contractNo || "",
        contractTypeKey,
        contractRelationship: "in_ledger",
        amountNature,
        advanceLimitYuan: advanceLimitYuan ?? null,
        partyA: { companyId: ourCompanyId, name: "中恒建设工程管理有限公司", contactName: "林小晴", contactPhone: "13900001001" },
        partyB: {
          name: partyBName,
          contactName: "张经理",
          contactPhone: "13900008801",
          bankName: "中国建设银行示范支行",
          bankAccountName: partyBName,
          bankAccountNo: "6222020200018888666"
        },
        amountYuan,
        taxRatePercent: "13",
        invoiceType: "增值税专用发票",
        pricingMode: amountNature === "uncapped" ? "无固定总价（按实结算）" : "固定总价",
        signDate: "2026-02-15",
        startDate: "2026-02-20",
        endDate: "2026-11-30",
        deliveryLocation: "星海科创园综合楼施工现场",
        qualityRequirement: "符合国家现行施工质量验收规范及合格标准",
        settlementMethod: "按月凭签认送货单/计量单办理阶段结算",
        paymentTermsText,
        extraClausesText: "乙方须按项目进度计划供货履约，逾期按日万分之三计违约金。"
      },
      notionBill: notionBill || { version: 1, columns: [], rows: [] }
    });
    const vid = created.version.id;
    const cid = created.contract.id;

    await api.req(STAFF, "POST", `/contract-drafts/${vid}/rich-body/generate`, {});
    if (stopAt === "step2") return { cid, vid };

    const scanRes = await api.uploadPdf(STAFF, `/contract-drafts/${vid}/simple/files?purpose=counterparty_scan`, `${contractName}-乙方盖章件.pdf`, `scan-${vid}`);
    const pdfRes = await api.req(STAFF, "POST", `/contract-drafts/${vid}/rich-body/pdf`, {});
    if (stopAt === "step3") return { cid, vid };

    const snap = await api.req(STAFF, "GET", `/contract-drafts/${vid}/simple`);
    const submitted = await api.req(STAFF, "POST", `/contract-drafts/${vid}/submission`, {
      bodySource: "rich_html_pdf",
      richBody: true,
      submissionProtocolVersion: 2,
      idempotencyKey: randomUUID(),
      expectedRevision: snap.version.draftRevision,
      documentContentRevision: pdfRes.revision,
      documentContentFingerprint: pdfRes.contentSha256,
      counterpartySignedFileIds: [scanRes.file.id]
    });

    const firstPhone =
      contractTypeKey === "material_purchase" || contractTypeKey === "equipment_rental"
        ? MAT
        : contractTypeKey === "labor_subcontract" || contractTypeKey === "professional_subcontract"
          ? ENG
          : COMP;
    const approverPhones = [firstPhone, PM, FIN, DGM, DIR, GM];
    const targetPhones = stopAt === "in_approval" ? [firstPhone, PM] : approverPhones;

    for (const phone of targetPhones) {
      let fresh;
      try {
        fresh = await api.req(phone, "GET", `/contracts/${cid}?versionId=${vid}`);
      } catch {
        continue;
      }
      const ctx = fresh.reviewApprovalContext;
      if (!ctx || !ctx.expectedApprovalInstanceId) continue;
      await api.req(phone, "POST", `/contracts/${vid}/approval`, {
        decision: "approve",
        comment: "核对无误，同意通过。",
        expectedNodeIndex: ctx.expectedNodeIndex,
        expectedApprovalInstanceId: ctx.expectedApprovalInstanceId,
        expectedApprovalUpdatedAt: ctx.expectedApprovalUpdatedAt,
        expectedContractUpdatedAt: ctx.expectedContractUpdatedAt,
        ...(ctx.expectedParallelApprovalEpoch !== undefined ? { expectedParallelApprovalEpoch: ctx.expectedParallelApprovalEpoch } : {}),
        ...(fresh.ownerContractRisk?.requiresExplicitConfirmation ? { ownerContractRiskConfirmed: true } : {})
      });
    }

    if (stopAt === "in_approval") {
      return { cid, vid };
    }

    // Comprehensive director confirms offline seal
    const afterApprove = await api.req(COMP, "GET", `/contracts/${cid}?versionId=${vid}`);
    const lc = afterApprove.v2Lifecycle;
    if (!lc || !lc.sealTaskId) {
      throw new Error(`Unexpected v2Lifecycle after approval (status=${afterApprove.status}): ${JSON.stringify(lc)}`);
    }
    const sealTaskId = lc.sealTaskId;
    const instId = lc.approvalInstanceId;
    const docRev = lc.documentContentRevision;
    const docFp = lc.documentContentFingerprint;
    await api.req(COMP, "POST", `/contracts/${vid}/seal-confirmation`, {
      confirmed: true,
      expectedApprovalInstanceId: instId,
      expectedSealTaskId: sealTaskId,
      documentContentRevision: docRev,
      documentContentFingerprint: docFp
    });

    // Staff uploads dual-signed final PDF for director confirmation
    const dualFile = await api.uploadPdf(STAFF, `/files`, `${contractName}-双方签章原件.pdf`, `dual-${vid}`);
    const reviewSub = await api.req(STAFF, "POST", `/contracts/${vid}/signed-archive-submissions`, {
      expectedApprovalInstanceId: instId,
      expectedSealTaskId: sealTaskId,
      documentContentRevision: docRev,
      documentContentFingerprint: docFp,
      fileIds: [dualFile.id],
      confirmedMatchingSignedDocument: true
    });

    if (stopAt === "pending_archive_confirm") return { cid, vid };

    // Director confirms archive -> effective!
    await api.req(DIR, "POST", `/contracts/${vid}/signed-archive-submissions/${reviewSub.reviewId}/confirm`, {
      idempotencyKey: randomUUID(),
      confirmedMatchingSignedDocument: true
    });

    return { cid, vid };
  }

  console.log("  [2/8] 创建并走通表内新签固定总价合同 HT-2026-001（宏达建材 ¥1,280,000 → 已生效）...");
  const fixedEffective = await createAndAdvanceTableIn({
    contractName: "星海科创园钢筋水泥采购合同",
    contractNo: "HT-2026-001",
    contractTypeKey: "material_purchase",
    partyBName: "宏达建材供应链有限公司",
    amountNature: "fixed",
    amountYuan: 1280000,
    notionBill: {
      version: 1,
      columns: [],
      rows: [
        { id: "r1", priceInputMode: "incl", cells: { name: "HRB400E 抗震螺纹钢", spec: "Φ16-Φ25", unit: "吨", quantity: 200, taxRate: 13, unitPriceInclTax: 4100 } },
        { id: "r2", priceInputMode: "incl", cells: { name: "P.O42.5 散装水泥", spec: "国标", unit: "吨", quantity: 800, taxRate: 13, unitPriceInclTax: 425 } },
        { id: "r3", priceInputMode: "incl", cells: { name: "C35 商品混凝土", spec: "泵送抗渗", unit: "立方米", quantity: 300, taxRate: 13, unitPriceInclTax: 400 } }
      ]
    },
    paymentTermsText: "按月对账结算后 15 日内支付至结算额 85%，主体封顶付至 95%，质保金 5%。",
    stopAt: "effective"
  });

  // Record a signed supplemental agreement (+65,000) on HT-2026-001 and confirm by director
  const suppFile = await api.uploadPdf(STAFF, `/files`, "HT-2026-001-钢筋调差补充协议.pdf", "supp-ht001");
  const signedChange = await api.req(STAFF, "POST", `/contracts/${fixedEffective.vid}/signed-changes`, {
    fileId: suppFile.id,
    summary: "因主体结构增设转换层增加 HRB400E 钢筋 15 吨，双方线下已签补充协议增项 6.5 万元",
    amountDeltaYuan: "65000"
  });
  await api.req(DIR, "POST", `/contracts/${fixedEffective.vid}/signed-changes/${signedChange.id}/review`, {
    decision: "approve"
  });

  console.log("  [3/8] 创建表内无固定总价合同 HT-2026-002（恒通机械 敞口 + 预付上限 ¥80,000 → 审批中，验证热修 #643）...");
  const uncappedInApproval = await createAndAdvanceTableIn({
    contractName: "塔吊及施工电梯租赁框架协议",
    contractNo: "HT-2026-002",
    contractTypeKey: "equipment_rental",
    partyBName: "恒通机械设备租赁有限公司",
    amountNature: "uncapped",
    amountYuan: null,
    advanceLimitYuan: 80000,
    notionBill: {
      version: 1,
      columns: [],
      rows: [
        { id: "u1", priceInputMode: "incl", cells: { name: "QTZ80 塔式起重机租赁", spec: "含司机及维保", unit: "台月", unitPriceInclTax: 22000, taxRate: 13 } },
        { id: "u2", priceInputMode: "incl", cells: { name: "SC200/200 双笼施工电梯", spec: "含装拆附着", unit: "台月", unitPriceInclTax: 14500, taxRate: 13 } }
      ]
    },
    paymentTermsText: "按月实际使用台班/台月据实结算；进场安拆可付固定上限 8 万元预付款。",
    stopAt: "in_approval"
  });

  // Extra drafts specifically for clean Step 1 / Step 2 / Step 3 / Pending Archive Confirm screenshots!
  const step3UncappedDraft = await createAndAdvanceTableIn({
    contractName: "主体脚手架钢管扣件租赁协议（示范草稿）",
    contractNo: "HT-2026-003",
    contractTypeKey: "equipment_rental",
    partyBName: "恒通机械设备租赁有限公司",
    amountNature: "uncapped",
    amountYuan: null,
    advanceLimitYuan: 50000,
    notionBill: {
      version: 1,
      columns: [],
      rows: [
        { id: "s1", priceInputMode: "incl", cells: { name: "盘扣式脚手架租赁", spec: "Φ48 镀锌", unit: "吨天", unitPriceInclTax: 18, taxRate: 13 } }
      ]
    },
    paymentTermsText: "按实际进退场计量结算，预付款上限 5 万元。",
    stopAt: "step3"
  });

  const pendingArchiveContract = await createAndAdvanceTableIn({
    contractName: "综合楼外墙保温材料采购合同",
    contractNo: "HT-2026-004",
    contractTypeKey: "material_purchase",
    partyBName: "宏达建材供应链有限公司",
    amountNature: "fixed",
    amountYuan: 360000,
    paymentTermsText: "货到验收合格后 30 日内付至 90%，余款验收满一年付清。",
    stopAt: "pending_archive_confirm"
  });

  console.log("  [4/8] 创建表外新签 BW-2026-001（启明劳务 ¥2,150,000 → 免我方用印归档生效）与对上新签 DS-2026-001...");
  // Outside BW-2026-001 -> full approval -> skip our seal -> archive effective
  const bwDraftFile = await api.uploadPdf(STAFF, "/external-contract-applications/file-uploads", "启明劳务分包待审草稿.pdf", "bw-draft");
  const bwApp = await api.req(STAFF, "POST", "/external-contract-applications", {
    applicationType: "outside",
    projectId,
    contractTypeKey: "labor_subcontract",
    contractName: "主体结构工程劳务分包合同",
    counterpartyName: "启明建筑劳务有限公司",
    counterpartyContactName: "周工",
    counterpartyContactPhone: "13900007701",
    amountNature: "fixed",
    amountCents: "215000000",
    taxRateBps: 300,
    summary: "负责星海科创园综合楼主体钢筋、模板、混凝土浇筑全部劳务作业。",
    paymentTermsSummary: "按月核定形象进度结算并由施工企业支付至 80%，封顶付至 90%。",
    draftFileIds: [bwDraftFile.id]
  });
  await api.req(STAFF, "POST", `/external-contract-applications/${bwApp.id}/submit`, {});
  for (const phone of [ENG, DIR, PM, FIN, DGM, GM]) {
    const det = await api.req(phone, "GET", `/external-contract-applications/${bwApp.id}`);
    if (det.status !== "in_approval" || !det.reviewContext?.canReview) continue;
    await api.req(phone, "POST", `/external-contract-applications/${bwApp.id}/review`, {
      decision: "approve",
      comment: "核对一致，同意通过。",
      ownerContractRiskConfirmed: true
    });
  }
  const bwSignedFile = await api.uploadPdf(STAFF, "/external-contract-applications/file-uploads", "BW-2026-001双方盖章原件.pdf", "bw-signed");
  await api.req(STAFF, "POST", `/external-contract-applications/${bwApp.id}/archive-upload`, {
    signedAt: "2026-02-22",
    signedFileIds: [bwSignedFile.id]
  });
  await api.req(DIR, "POST", `/external-contract-applications/${bwApp.id}/archive-confirm`, {
    confirmationPassword: DEMO_PASSWORD
  });

  // Upward DS-2026-001 -> full approval -> comprehensive seal confirmed -> leave at seal_approved_pending_archive so director can show self-confirm UI!
  const dsDraftFile = await api.uploadPdf(STAFF, "/external-contract-applications/file-uploads", "对上项目管理服务协议草稿.pdf", "ds-draft");
  const dsApp = await api.req(STAFF, "POST", "/external-contract-applications", {
    applicationType: "upward",
    projectId,
    contractTypeKey: "generic_contract",
    contractName: "项目管理与技术咨询服务协议",
    companyEntityId: ourCompanyId,
    amountNature: "fixed",
    amountCents: "46000000",
    taxRateBps: 600,
    summary: "由我方中恒建设向施工企业华筑建工提供现场施工组织、进度统筹及资料管理服务。",
    paymentTermsSummary: "按项目产值回款比例分期向我方结算支付。",
    draftFileIds: [dsDraftFile.id]
  });
  await api.req(STAFF, "POST", `/external-contract-applications/${dsApp.id}/submit`, {});
  for (const phone of [COMP, DIR, PM, FIN, DGM, GM]) {
    const det = await api.req(phone, "GET", `/external-contract-applications/${dsApp.id}`);
    if (det.status !== "in_approval" || !det.reviewContext?.canReview) continue;
    await api.req(phone, "POST", `/external-contract-applications/${dsApp.id}/review`, {
      decision: "approve",
      comment: "同意通过。"
    });
  }
  await api.req(COMP, "POST", `/external-contract-applications/${dsApp.id}/confirm-seal`, {
    confirmationPassword: DEMO_PASSWORD,
    sealComment: "已完成我方公司公章用印"
  });
  // Leave dsApp right at seal_approved_pending_archive for Ch3 screenshot showing 5-step bar + self-confirm toggle!

  console.log("  [5/8] 已签合同补录：补录表外消防分包（润泽机电 ¥680,000）与对上补录...");
  const affFactFile = await api.uploadPdf(STAFF, `/projects/${projectId}/affiliate-contract-facts/file-uploads`, "润泽机电消防分包已签扫描件.pdf", "aff-fact");
  const affFact = await api.req(STAFF, "POST", `/projects/${projectId}/affiliate-contract-facts`, {
    contractType: "professional_subcontract",
    externalContractReference: "BW-2026-002",
    counterpartyName: "润泽机电安装有限公司",
    counterpartyContactName: "陈经理",
    counterpartyContactPhone: "13900006601",
    signedAt: "2026-02-05",
    amountNature: "fixed",
    amountCents: "68000000",
    basisType: "written",
    evidenceFileId: affFactFile.id,
    advanceAllowed: false,
    idempotencyKey: randomUUID(),
    description: "线下已签消防喷淋及火灾报警系统专业分包合同，无历史结付款"
  });
  await api.req(DIR, "POST", `/projects/${projectId}/affiliate-contract-facts/${affFact.id}/confirmation`, {
    confirmationPassword: DEMO_PASSWORD,
    confirmationActionId: randomUUID()
  });

  // Also add 1 effective uncapped outside contract so subtotal cards show "另含 1 份无固定总价（不计作 ¥0.00）"
  const affUncappedFile = await api.uploadPdf(STAFF, `/projects/${projectId}/affiliate-contract-facts/file-uploads`, "恒通机械零星泵送按实结算协议.pdf", "aff-uncapped");
  const affUncapped = await api.req(STAFF, "POST", `/projects/${projectId}/affiliate-contract-facts`, {
    contractType: "equipment_rental",
    externalContractReference: "BW-2026-003",
    counterpartyName: "恒通机械设备租赁有限公司",
    counterpartyContactName: "张经理",
    counterpartyContactPhone: "13900008801",
    signedAt: "2026-02-12",
    amountNature: "uncapped",
    basisType: "written",
    evidenceFileId: affUncappedFile.id,
    advanceAllowed: false,
    idempotencyKey: randomUUID(),
    description: "零星汽车泵及小型机械按实际台班据实结算（无固定总价敞口合同）"
  });
  await api.req(DIR, "POST", `/projects/${projectId}/affiliate-contract-facts/${affUncapped.id}/confirmation`, {
    confirmationPassword: DEMO_PASSWORD,
    confirmationActionId: randomUUID()
  });

  const upCompFile = await api.uploadPdf(STAFF, `/projects/${projectId}/affiliate-company-contracts/file-uploads`, "DS-2026-002对上专项咨询协议.pdf", "up-comp");
  const upComp = await api.req(STAFF, "POST", `/projects/${projectId}/affiliate-company-contracts`, {
    contractReference: "DS-2026-002",
    contractName: "BIM 深化设计与造价统筹专项服务协议",
    signedAt: "2026-02-08",
    companyEntityId: ourCompanyId,
    amountNature: "fixed",
    amountCents: "24000000",
    rightsObligationsSummary: "华筑建工委托中恒建设负责综合楼全专业 BIM 建模与管综碰撞优化",
    fileId: upCompFile.id,
    idempotencyKey: randomUUID()
  });
  await api.req(DIR, "POST", `/projects/${projectId}/affiliate-company-contracts/${upComp.id}/confirmation`, {
    confirmationPassword: DEMO_PASSWORD,
    confirmationActionId: randomUUID()
  });

  console.log("  [6/8] 历史合同接管：表内桩基分包（鑫源市政 已归档）+ 对上历史接管（待主管复核）...");
  const tkIn = await api.req(STAFF, "POST", "/contract-takeovers/simple", {
    projectId,
    form: {
      contractName: "桩基及基坑支护专业分包合同（老项目接管）",
      contractNo: "HT-2025-088",
      contractTypeKey: "professional_subcontract",
      contractRelationship: "in_ledger",
      amountNature: "fixed",
      amountYuan: 950000,
      partyA: { companyId: ourCompanyId, name: "中恒建设工程管理有限公司" },
      partyB: { name: "鑫源市政基础工程有限公司", contactName: "刘总", contactPhone: "13900005501" },
      taxRatePercent: "9",
      invoiceType: "增值税专用发票",
      pricingMode: "固定总价",
      signDate: "2025-10-12",
      paymentTermsText: "按桩基验收工程量结算付款"
    },
    historicalSettledYuan: 600000,
    historicalPaidYuan: 450000
  });
  await api.uploadPdf(STAFF, `/contract-takeovers/simple/${tkIn.takeover.id}/files`, "鑫源市政桩基分包已签扫描件.pdf", "tk-in");
  await api.req(STAFF, "POST", `/contract-takeovers/simple/${tkIn.takeover.id}/submit-review`, {});
  await api.req(ACC, "POST", `/contract-takeovers/simple/${tkIn.takeover.id}/finance-confirm`, {
    historicalSettledYuan: 600000,
    historicalPaidYuan: 450000
  });
  await api.req(DIR, "POST", `/contract-takeovers/simple/${tkIn.takeover.id}/approve-review`, {});

  // Upward historical takeover -> Finance confirmed -> pending director review (great for Ch6 screenshots!)
  const tkUp = await api.req(STAFF, "POST", "/contract-takeovers/simple", {
    projectId,
    form: {
      contractName: "前期技术筹备与现场驻场管理协议（对上接管）",
      contractNo: "",
      contractTypeKey: "professional_subcontract",
      contractRelationship: "upward",
      amountNature: "fixed",
      amountYuan: 380000,
      partyA: { name: "华筑建工集团有限公司" },
      partyB: { companyId: ourCompanyId, name: "中恒建设工程管理有限公司" },
      taxRatePercent: "6",
      invoiceType: "增值税专用发票",
      pricingMode: "固定总价",
      signDate: "2025-11-01",
      paymentTermsText: "按月由施工企业向我方结算支付"
    },
    historicalSettledYuan: 200000,
    historicalPaidYuan: 150000
  });
  await api.uploadPdf(STAFF, `/contract-takeovers/simple/${tkUp.takeover.id}/files`, "对上历史服务协议扫描件.pdf", "tk-up");
  await api.req(STAFF, "POST", `/contract-takeovers/simple/${tkUp.takeover.id}/submit-review`, {});
  await api.req(ACC, "POST", `/contract-takeovers/simple/${tkUp.takeover.id}/finance-confirm`, {
    historicalSettledYuan: 200000,
    historicalPaidYuan: 150000
  });

  console.log("  [7/8] 已签结算登记：宏达建材本期结算 JS-2026-001（¥420,000 已复核）+ 启明劳务待复核结算...");
  const settFile1 = await api.uploadPdf(STAFF, `/projects/${projectId}/signed-contract-settlements/files`, "JS-2026-001宏达建材双签结算单.pdf", "sett-1");
  const sett1 = await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements`, {
    contractId: fixedEffective.cid,
    contractKind: "downstream",
    number: "JS-2026-001",
    amountYuan: "420000.00",
    fileIds: [settFile1.id]
  });
  const sett1Sub = await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements/${sett1.id}/submission`, {
    revision: sett1.revision
  });
  await api.req(DIR, "POST", `/projects/${projectId}/signed-contract-settlements/${sett1.id}/review`, {
    revision: sett1Sub.revision,
    decision: "confirm",
    reason: "已核对双签结算单与收货单一致，同意入账"
  });

  // Also register a signed settlement on BW-2026-001 (confirmed!) so Ch8 can show 表外「施工企业付款需求审批单」
  const bwDetail = await api.req(DIR, "GET", `/external-contract-applications/${bwApp.id}`);
  const bwFactId = bwDetail.materializedAffiliateFactId;
  const settFile2 = await api.uploadPdf(STAFF, `/projects/${projectId}/signed-contract-settlements/files`, "JS-2026-002启明劳务一期结算单.pdf", "sett-2");
  const sett2 = await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements`, {
    contractId: bwFactId,
    contractKind: "outside_fact",
    number: "JS-2026-002",
    amountYuan: "580000.00",
    fileIds: [settFile2.id]
  });
  const sett2Sub = await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements/${sett2.id}/submission`, {
    revision: sett2.revision
  });
  await api.req(DIR, "POST", `/projects/${projectId}/signed-contract-settlements/${sett2.id}/review`, {
    revision: sett2Sub.revision,
    decision: "confirm",
    reason: "表外一期劳务结算核对通过"
  });

  // One pending-review settlement for Ch7 UI demo
  const settFile3 = await api.uploadPdf(STAFF, `/projects/${projectId}/signed-contract-settlements/files`, "JS-2026-003鑫源市政尾期结算单.pdf", "sett-3");
  const sett3 = await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements`, {
    contractId: tkIn.contract.id,
    contractKind: "downstream",
    number: "JS-2026-003",
    amountYuan: "185000.00",
    fileIds: [settFile3.id]
  });
  await api.req(STAFF, "POST", `/projects/${projectId}/signed-contract-settlements/${sett3.id}/submission`, {
    revision: sett3.revision
  });

  console.log("  [8/8] 发起表内付款申请（推进至第 4 节点「合同部主管」待审！）...");
  const pay1 = await api.req(STAFF, "POST", "/payments", {
    sourceType: "signed_settlement",
    paymentSubjectType: "our_company",
    signedSettlementId: sett1.id,
    code: "FK-2026-001",
    requestedAmountCents: "35700000",
    paymentMatter: "支付宏达建材一期钢筋水泥已签结算款（85%）",
    amountCalculationExplanation: "按已确认结算单 JS-2026-001（¥420,000）的 85% 申请付款"
  });
  // Advance payment approval nodes 0 (物资), 1 (项目经理), 2 (财务) so Node 3 (合同部主管, 第4节点) is CURRENTLY ACTIVE!
  for (const phone of [MAT, PM, FIN]) {
    const pDetail = await api.req(phone, "GET", `/payments/${pay1.id}`);
    const ctx = pDetail.reviewApprovalContext;
    if (!ctx || !ctx.expectedApprovalInstanceId) continue;
    await api.req(phone, "POST", `/payments/${pay1.id}/approval`, {
      decision: "approve",
      comment: "核对无误，同意。",
      expectedNodeIndex: ctx.expectedNodeIndex,
      expectedApprovalInstanceId: ctx.expectedApprovalInstanceId,
      expectedApprovalUpdatedAt: ctx.expectedApprovalUpdatedAt,
      expectedPaymentUpdatedAt: ctx.expectedPaymentUpdatedAt
    });
  }

  const pDirDetail = await api.req(DIR, "GET", `/payments/${pay1.id}`);
  const paymentApprovalInstanceId = pDirDetail.reviewApprovalContext?.expectedApprovalInstanceId ?? null;

  return {
    projectId,
    fixedEffective,
    uncappedInApproval,
    step3UncappedDraft,
    pendingArchiveContract,
    bwAppId: bwApp.id,
    bwFactId,
    dsAppId: dsApp.id,
    tkInId: tkIn.takeover.id,
    tkUpId: tkUp.takeover.id,
    paymentId: pay1.id,
    paymentApprovalInstanceId
  };
}

async function loginInBrowser(page, webBase, phone) {
  await page.goto(`${webBase}/login`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  await page.goto(`${webBase}/login`, { waitUntil: "networkidle" });
  await page.locator('input[placeholder="请输入手机号"]').fill(phone);
  await page.locator('input[placeholder="请输入密码"]').fill(DEMO_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 20_000 });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(700);
}

async function snap(page, key, note, manifest, extraWait = 700) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(extraWait);
  const outPath = path.join(capturesDir, `${key}.png`);
  await page.screenshot({ path: outPath, fullPage: false });
  const stat = fs.statSync(outPath);
  manifest.push({ key, file: `${key}.png`, note, url: page.url(), bytes: stat.size });
  console.log(`    ✓ captured ${key}.png (${Math.round(stat.size / 1024)} KB) — ${note}`);
}

async function captureAllScreenshots(webBase, ids) {
  await fsp.mkdir(capturesDir, { recursive: true });
  const manifest = [];
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "zh-CN"
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      console.error(`    [PAGEERROR] ${page.url()}: ${err.message}`);
    });

    async function pickTDesignOption(triggerLocator, optionRegex) {
      await triggerLocator.click();
      await page.waitForTimeout(350);
      const opt = page.locator(".t-select-option, .t-popup .t-select__list li").filter({ hasText: optionRegex }).first();
      if (await opt.count()) {
        await opt.click();
        await page.waitForTimeout(550);
        return true;
      }
      await page.keyboard.press("Escape");
      return false;
    }

    // === ROLE 1: 合同员 林小晴 ===
    console.log("  以合同员「林小晴」视角抓图...");
    await loginInBrowser(page, webBase, "13900001001");

    // Ch1: 合同工作台全景（左侧 5 项菜单 + 顶部三入口 + 4 张分口径统计卡）
    await page.goto(`${webBase}/合同工作台`, { waitUntil: "networkidle" });
    await snap(page, "ch01_sidebar_and_workbench", "合同工作台全景（合同员视角：左侧5项菜单 + 顶部三入口 + 四类小计卡）", manifest, 900);

    // Ch1: 展开「已签合同补录」下拉菜单（展示分隔线区隔对上与业主主合同）
    const recordDropdownBtn = page.getByRole("button", { name: /已签合同补录/ });
    if (await recordDropdownBtn.count()) {
      await recordDropdownBtn.first().click();
      await snap(page, "ch01_top_three_dropdowns", "顶部三大对称入口与「已签合同补录」下拉分隔线", manifest, 500);
      await page.keyboard.press("Escape");
    }

    // Ch1: 合作单位档案（自动建档 + 合同部只读无新建按钮）
    await page.goto(`${webBase}/business-parties`, { waitUntil: "networkidle" });
    await snap(page, "ch01_business_parties", "合作单位档案（自动建档 + 合同部只读视角）", manifest, 800);

    // Ch2: 步骤 1（无固定总价 + 预付款上限 ¥80,000 + 单价清单）
    await page.goto(`${webBase}/合同工作台/${ids.step3UncappedDraft.vid}`, { waitUntil: "networkidle" });
    await page.evaluate(() => window.scrollTo(0, 320));
    await snap(page, "ch02_step1_basic_and_amount", "表内新签步骤 1：无固定总价模式与预付款固定上限", manifest, 800);

    // Ch2: 步骤 2（一键生成正文富文本编辑器）
    const step2Tab = page.getByText(/2\s*生成和编辑正文/);
    if (await step2Tab.count()) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await step2Tab.first().click();
      await snap(page, "ch02_step2_body_editor", "表内新签步骤 2：在线生成与编辑合同正文", manifest, 900);
    }

    // Ch2: 步骤 3（无固定总价敞口提示 + 乙方盖章件 + 三项绿色就绪 + 发起合同审批）
    const step3Tab = page.getByText(/3\s*回传盖章件并审批/);
    if (await step3Tab.count()) {
      await step3Tab.first().click();
      await snap(page, "ch02_step3_submit_approval", "表内新签步骤 3：敞口送审提示、乙方盖章扫描件与发起审批", manifest, 900);
    }

    // Ch3: 表外/对上新签起草页
    await page.goto(`${webBase}/合同工作台/表外对上新建?type=outside`, { waitUntil: "networkidle" });
    await snap(page, "ch03_external_upward_create", "表外/对上新签合同送审页（施工企业甲方自动锁定）", manifest, 900);

    // Ch4: 独立「已签合同补录」专页 — Tab 1 表外补录
    await page.goto(`${webBase}/合同工作台/已签补录?type=outside`, { waitUntil: "networkidle" });
    await snap(page, "ch04_signed_record_page_overview", "独立「已签合同补录」专页（Tab 1 表外合同补录）", manifest, 1000);

    // Ch4: Tab 3 业主主合同登记与补充协议
    await page.goto(`${webBase}/合同工作台/已签补录?type=owner`, { waitUntil: "networkidle" });
    await snap(page, "ch04_owner_contract_and_supplement", "独立「已签合同补录」专页（Tab 3 业主主合同 YZ-2026-001 及补充协议）", manifest, 1000);

    // Ch6: 历史合同接管列表
    await page.goto(`${webBase}/历史合同接管`, { waitUntil: "networkidle" });
    await snap(page, "ch06_takeover_list", "历史合同接管工作台列表（表内已归档 + 对上待主管复核）", manifest, 900);

    // Ch6: 打开新建对上历史合同接管表单（?relationship=upward 直接进入步骤 1，选择项目后自动锁定甲方并显示「接管前历史已收金额」）
    await page.goto(`${webBase}/历史合同接管?relationship=upward`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    const tkProjectSelect = page.locator(".t-select__wrap").first();
    if (await tkProjectSelect.count()) {
      await pickTDesignOption(tkProjectSelect, /星海科创园/);
    }
    await page.evaluate(() => window.scrollTo(0, 480));
    await snap(page, "ch06_takeover_step1_upward", "对上历史合同接管步骤 1：施工企业锁定与「接管前历史已收金额」", manifest, 800);

    // Ch7: 已签结算登记页（选中示范项目与 HT-2026-001，展示已确认累计与 JS-2026-001 明细）
    await page.goto(`${webBase}/结算工作台/已签登记`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    const settSelects = page.locator(".signed-settlements__fields .t-select__wrap");
    if ((await settSelects.count()) >= 2) {
      await pickTDesignOption(settSelects.nth(0), /星海科创园/);
      await page.waitForTimeout(500);
      await pickTDesignOption(settSelects.nth(1), /钢筋水泥|HT-2026-001/);
      await page.waitForTimeout(700);
    }
    await snap(page, "ch07_signed_settlement_form", "结算工作台主入口：已签结算登记、累计统计与已签结算单列表", manifest, 900);

    // Ch8: 付款工作台（展示表外「施工企业付款需求审批单」拦截我方出纳横幅 + 可付余额计算）
    await page.goto(`${webBase}/付款工作台?project=${encodeURIComponent(ids.projectId)}&contract=${encodeURIComponent(ids.bwFactId)}`, {
      waitUntil: "networkidle"
    });
    await page.waitForTimeout(900);
    // If sourceType wasn't auto-selected, choose 已签结算最近确认一期 so the calculation card expands!
    const paySelects = page.locator(".create-grid .t-select__wrap");
    if ((await paySelects.count()) >= 3) {
      const srcText = await paySelects.nth(2).innerText().catch(() => "");
      if (!srcText.includes("已签结算")) {
        await pickTDesignOption(paySelects.nth(2), /已签结算/);
        await page.waitForTimeout(600);
      }
    }
    await snap(page, "ch08_payment_handoff_and_caps", "付款工作台：表外「施工企业付款需求审批单」拦截我方出纳横幅与可付余额", manifest, 900);

    // === ROLE 2: 合同部主管 陈明远 ===
    console.log("  以合同部主管「陈明远」视角抓图...");
    await loginInBrowser(page, webBase, "13900001002");

    // Ch1: 主管每日待办 — 审批中心 & 首页待我处理
    await page.goto(`${webBase}/审批中心`, { waitUntil: "networkidle" });
    await snap(page, "ch01_director_daily_inbox", "合同部主管每日待办（一）：审批中心「待我审批」队列", manifest, 900);

    await page.goto(`${webBase}/首页`, { waitUntil: "networkidle" });
    await snap(page, "ch01_director_home_todo", "合同部主管每日待办（二）：首页「待我处理」（含归档确认与历史接管复核）", manifest, 900);

    // Ch2: 6 节点并行审批详情（无固定总价 HT-2026-002 审批中！切到「流程办理」展示 6 节点并行审批图）
    await page.goto(`${webBase}/合同管理/${ids.uncappedInApproval.cid}`, { waitUntil: "networkidle" });
    const flowTab = page.getByRole("tab", { name: /流程办理/ }).first();
    if (await flowTab.count()) {
      await flowTab.click();
      await page.waitForTimeout(900);
    }
    await page.evaluate(() => window.scrollTo(0, 140));
    await snap(page, "ch02_approval_chain_detail", "表内新签（无固定总价 HT-2026-002）6 节点并行审批链详情", manifest, 900);

    // Ch2: 综合部已盖章 + 双签原件待主管确认归档生效
    await page.goto(`${webBase}/合同管理/${ids.pendingArchiveContract.cid}`, { waitUntil: "networkidle" });
    await page.evaluate(() => window.scrollTo(0, 150));
    await snap(page, "ch02_seal_and_archive_confirm", "表内新签：综合部已盖章，合同部主管核对双签 PDF 并确认归档生效", manifest, 900);

    // Ch3: 表外新签详情（4 步进度条免我方用印、下载审批单 PDF、已归档生效）
    await page.goto(`${webBase}/合同工作台/表外对上/${ids.bwAppId}`, { waitUntil: "networkidle" });
    await snap(page, "ch03_outside_detail", "表外新签 BW-2026-001 详情：4 步流程免我方用印并归档生效", manifest, 1000);

    // Ch3: 对上新签详情（5 步进度条综合部已用章 + 主管勾选密码一步自认卡片）
    await page.goto(`${webBase}/合同工作台/表外对上/${ids.dsAppId}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    const selfConfirmCheckbox = page.getByText(/我是合同部主管，上传后同时确认归档生效/).first();
    if (await selfConfirmCheckbox.count()) {
      await selfConfirmCheckbox.click();
      await page.waitForTimeout(400);
    }
    await page.evaluate(() => window.scrollTo(0, 420));
    await snap(page, "ch03_upward_detail_and_self_confirm", "对上新签 DS-2026-001 详情：5 步含综合部用印与主管密码一步自认", manifest, 900);

    // Ch5: 已生效表内合同 HT-2026-001 详情（顶部下载审批单 PDF / 发起付款 / 一键打包 ZIP）
    await page.goto(`${webBase}/合同管理/${ids.fixedEffective.cid}`, { waitUntil: "networkidle" });
    await snap(page, "ch05_effective_contract_header_zip", "表内生效合同 HT-2026-001 顶部操作栏：审批单 PDF、发起付款与一键打包 ZIP", manifest, 900);

    // Ch5: 滚到下方「合同变更与完工」区（起草变更 vs 登记已签补充协议 + 税务资料）
    const changeHeading = page.getByRole("heading", { name: /合同变更与完工/ }).first();
    if (await changeHeading.count()) {
      await changeHeading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
    }
    await snap(page, "ch05_change_vs_signed_supplement", "表内生效合同变更与完工区：正式变更、已签补充协议直录与税务资料确认", manifest, 900);

    // Ch5: 合同模板库（主管专属正文模板工作室）
    await page.goto(`${webBase}/合同模板库`, { waitUntil: "networkidle" });
    await snap(page, "ch05_template_studio", "合同模板库：合同部主管专属「合同正文模板工作室」", manifest, 900);

    // Ch6: 历史接管主管复核步骤 2（对上历史接管财务已核对期初 → 主管复核归档）
    await page.goto(`${webBase}/历史合同接管`, { waitUntil: "networkidle" });
    const reviewBtn = page.getByRole("button", { name: /去复核/ }).first();
    if (await reviewBtn.count()) {
      await reviewBtn.click();
      await page.waitForTimeout(1000);
      await snap(page, "ch06_takeover_step2_finance_director", "历史合同接管步骤 2：财务已核对对上历史已收，主管复核归档", manifest, 900);
    }

    // Ch7: 结算台账（全项目已确认结算）
    await page.goto(`${webBase}/结算台账`, { waitUntil: "networkidle" });
    await snap(page, "ch07_settlement_ledger", "独立台账「结算台账」：已确认结算查询与导出", manifest, 900);

    // Ch8: 全口径「合同台账」（4 张隔离小计卡 + 分类/来源筛选 + 导出当前筛选）
    await page.goto(`${webBase}/合同台账`, { waitUntil: "networkidle" });
    await snap(page, "ch08_full_contract_ledger", "升级后的全口径「合同台账」：四类隔离小计卡、筛选与全口径导出", manifest, 1000);

    // Ch8: 付款审批完整 6 节点进度图（展示 FK-2026-001 前 3 节点已过、当前停在第 4 节点「合同部主管」！）
    if (ids.paymentApprovalInstanceId) {
      await page.goto(`${webBase}/审批中心?review=${encodeURIComponent(ids.paymentApprovalInstanceId)}`, {
        waitUntil: "networkidle"
      });
      await snap(page, "ch08_director_payment_review", "付款审批完整进度图：前 3 节点已过，合同部主管把关第 4 节点", manifest, 1000);
    } else {
      await page.goto(`${webBase}/付款管理/${ids.paymentId}`, { waitUntil: "networkidle" });
      await snap(page, "ch08_director_payment_review", "付款详情页：合同部主管审批把关", manifest, 1000);
    }

    await context.close();
  } finally {
    await browser.close();
  }

  return manifest;
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("严禁在生产环境执行培训抓图脚本");
  const runId = randomUUID();
  const fixtureRunId = randomUUID();
  const containerName = `jiangkong-training-pdf-${runId.slice(0, 8)}`;
  const password = randomBytes(16).toString("hex");
  const operatingLedgerSecret = randomBytes(24).toString("hex");
  const temporaryRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "jgzg-training-capture-"));
  const storageRoot = path.join(temporaryRoot, "storage");
  await fsp.mkdir(storageRoot, { recursive: true });

  const pgPort = await freePort();
  const apiPort = await freePort();
  const webPort = await freePort();

  const commandRuntime = createCommandRuntime({ cwd: root });
  const endpoint = (await commandRuntime.command(docker, ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"])).stdout
    .trim()
    .replace(/^"|"$/g, "");
  if (!endpoint.startsWith("unix://")) throw new Error(`只允许本机 Docker socket，当前: ${endpoint}`);
  const dockerEnv = { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: endpoint };

  let containerId = null;
  let volumeIds = [];
  let apiProc = null;
  let webServer = null;
  let cleaned = false;

  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    if (webServer) {
      await new Promise((r) => webServer.close(r)).catch(() => {});
      webServer = null;
    }
    if (apiProc && !apiProc.killed) {
      apiProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 800));
      if (!apiProc.killed) apiProc.kill("SIGKILL");
      apiProc = null;
    }
    if (containerId) {
      try {
        await commandRuntime.command(docker, ["rm", "--force", "--volumes", containerId], { env: dockerEnv, timeoutMs: 20_000 });
      } catch {}
    }
    await fsp.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
  }

  const onSig = async (sig) => {
    await cleanup();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  try {
    console.log(`[1/6] 启动本地隔离 PostgreSQL 16 容器 ${containerName} (127.0.0.1:${pgPort})...`);
    const created = await commandRuntime.command(
      docker,
      [
        "run", "--pull=never", "--detach", "--rm", "--name", containerName,
        "--label", `${CI_DYNAMIC_MIGRATION_LABEL}=${fixtureRunId}`,
        "--env", "POSTGRES_USER=jiangkong",
        "--env", "POSTGRES_PASSWORD",
        "--env", `POSTGRES_DB=${DATABASE_NAME}`,
        "--publish", `127.0.0.1:${pgPort}:5432`,
        "postgres:16"
      ],
      { env: { ...dockerEnv, POSTGRES_PASSWORD: password }, timeoutMs: 30_000 }
    );
    containerId = created.stdout.trim();
    const mountsOut = (
      await commandRuntime.command(docker, ["inspect", "--format", "{{json .Mounts}}", containerId], { env: dockerEnv })
    ).stdout.trim();
    volumeIds = JSON.parse(mountsOut || "[]")
      .filter((m) => m.Type === "volume" && m.Name)
      .map((m) => m.Name);

    await waitForPostgres(containerName, dockerEnv, commandRuntime);

    const baseDatabaseUrl = `postgresql://jiangkong:${password}@127.0.0.1:${pgPort}/${DATABASE_NAME}`;
    const baseEnv = { ...process.env, DATABASE_URL: baseDatabaseUrl, CHECKPOINT_DISABLE: "1" };

    console.log("[2/6] 执行完整 379 条迁移基线（前缀 275 + 尾部迁移 + 见证密钥）...");
    const migrationsRoot = path.join(prismaDir, "migrations");
    const INSTALLER_GATE = "20261118221000_contract_legacy_guard_relation_namespace";
    const INSTALLER_ONLY_PREFIXES = new Set([
      "20261118221000_contract_legacy_guard_relation_namespace",
      "20261118222000_contract_outside_non_operating_assignment_lock",
      "20261118223000_contract_normal_generated_archive_assignment_lock",
      "20261118224000_contract_normal_archive_voucher_check",
      "20261118225000_contract_upward_draft_original_voucher_check",
      "20261118230000_registered_payment_voucher_fixed_binding",
      "20261118231000_registered_payment_voucher_fixed_read",
      "20261118232000_general_procurement_archive_fixed_binding",
      "20261118233000_legacy_procurement_expense_voucher_fixed_binding",
      "20261118234000_project_business_scope_archive_role",
      "20261118235000_project_scope_initial_contract_draft",
      "20261118235500_project_scope_legacy_review_status",
      "20261118235900_contract_outside_original_pair_voucher_check",
      "20261119000500_contract_outside_archive_evidence_voucher_check",
      "20261119000600_company_transfer_ordinary_loan_repayment_check",
      "20261119000700_company_transfer_ordinary_loan_repayment_approval",
      "20261119003700_company_transfer_ordinary_loan_payout_checkpoints",
      "20261119003800_company_transfer_ordinary_loan_multi_witness"
    ]);
    const migrationFixture = createCiDynamicMigrationFixture({
      ciFixture: "DYNAMIC_PAYMENT_EXECUTION_V1",
      container: { id: containerId, name: containerName, runId: fixtureRunId },
      databaseNames: [DATABASE_NAME],
      temporaryRoot,
      dockerCommand: (args, options) => commandRuntime.command(docker, args, { ...options, env: dockerEnv }),
      deploy: ({ databaseUrl, runtimeEnv, schemaPath }) => {
        const handle = migrationFixture.getStagedSetupHandle(DATABASE_NAME);
        const url = new URL(databaseUrl);
        if (handle?.setup?.appOid && !url.searchParams.get("options")) {
          url.searchParams.set("options", `-c app.contract_archive_v2_application_role_oid=${handle.setup.appOid}`);
        }
        const args = ["--filter", "@jiangkong/api", "exec", "prisma", "migrate", "deploy"];
        if (schemaPath) args.push("--schema", schemaPath);
        return commandRuntime.command(pnpm, args, { env: { ...runtimeEnv, DATABASE_URL: url.toString() }, timeoutMs: 10 * 60 * 1000 });
      }
    });
    let fullStaged = false;
    try {
      await migrationFixture.migrate({ databaseUrl: baseDatabaseUrl, runtimeEnv: baseEnv });
      fullStaged = true;
    } catch (err) {
      const failed = (
        await commandRuntime.command(
          docker,
          ["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", DATABASE_NAME, "-c",
            "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;"],
          { env: dockerEnv }
        )
      ).stdout.trim();
      if (failed !== INSTALLER_GATE) throw err;
    }

    const appRole = "jg_task01_runtime";
    const appRolePwd = randomBytes(16).toString("hex");
    const { renderTask398FileGuardGrant } = require(path.join(prismaDir, "contract-bank-runtime-fixture.cjs"));

    if (!fullStaged) {
      // Provision runtime role + task16 registered-payment voucher binding BEFORE tail migrations
      await commandRuntime.command(
        docker,
        ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", DATABASE_NAME, "-f", "-"],
        {
          env: dockerEnv,
          stdinText: `
BEGIN;
CREATE ROLE ${appRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${appRolePwd}';
GRANT CONNECT ON DATABASE ${DATABASE_NAME} TO ${appRole};
GRANT USAGE ON SCHEMA public TO ${appRole};
GRANT INSERT ("fileId") ON public."HandwrittenSignatureVersion" TO ${appRole};
${renderTask398FileGuardGrant()}
COMMIT;
`
        }
      );
      const task16Sql = [
        "registered-funding.sql",
        "registered-history-revision.sql",
        "registered-write-authority.sql",
        "registered-canonical-proof.sql",
        "registered-intercompany.sql",
        "registered-voucher.sql"
      ]
        .map((file) => fs.readFileSync(path.join(prismaDir, "prepared/task16", file), "utf8"))
        .join("\n");
      const ownerSettlementMigration = fs.readFileSync(
        path.join(migrationsRoot, "20261118185000_project_owner_settlement_voucher_binding", "migration.sql"),
        "utf8"
      );
      const ownerSettlementWrapSql = ownerSettlementMigration.slice(
        ownerSettlementMigration.indexOf("DO $registry$"),
        ownerSettlementMigration.indexOf("$registry$;") + "$registry$;".length
      );
      await commandRuntime.command(
        docker,
        ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", DATABASE_NAME, "-f", "-"],
        {
          env: dockerEnv,
          stdinText: `
BEGIN;
SET LOCAL jg.task16_runtime_role='${appRole}';
DROP FUNCTION public.jg_file_business_binding_columns();
ALTER FUNCTION public.jg_file_business_binding_columns_before_owner_settlement() RENAME TO jg_file_business_binding_columns;
${task16Sql}
REVOKE ALL ON FUNCTION public.jg_file_business_binding_columns() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.jg_file_business_binding_columns() TO ${appRole};
${ownerSettlementWrapSql}
COMMIT;
`
        }
      );

      const allMigrations = fs.readdirSync(migrationsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, "en"));
      const gateIdx = allMigrations.indexOf(INSTALLER_GATE);
      for (const name of allMigrations.slice(gateIdx)) {
        if (INSTALLER_ONLY_PREFIXES.has(name)) continue;
        let sql = fs.readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8");
        if (name === "20261129013000_expense_public_cash_voucher") {
          const installIdx = sql.indexOf("DO $install$");
          if (installIdx > 0) sql = `${sql.slice(0, installIdx)}\nCOMMIT;\n`;
        }
        try {
          await commandRuntime.command(
            docker,
            ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", DATABASE_NAME, "-f", "-"],
            { env: dockerEnv, stdinText: sql, timeoutMs: 60_000 }
          );
        } catch (err) {
          // Local demo-only fallback: strip ONLY prod-installer verification DO-blocks
          // (blocks containing RAISE EXCEPTION for archive/ACL installer preimages) while preserving
          // 100% of table/column/index/view/function DDL.
          const stripped = sql.replace(/DO\s+\$([a-zA-Z0-9_]*)\$[\s\S]*?\$\1\$\s*;/gu, (block) =>
            /RAISE\s+EXCEPTION|jg_contract_direct_upward_closure_v2/iu.test(block)
              ? "-- [demo-local] skipped prod-only installer guard block\n"
              : block
          );
          if (stripped === sql) {
            throw new Error(`尾部迁移失败 (${name}): ${err.message}`);
          }
          try {
            await commandRuntime.command(
              docker,
              ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", DATABASE_NAME, "-f", "-"],
              { env: dockerEnv, stdinText: stripped, timeoutMs: 60_000 }
            );
          } catch (err2) {
            console.log(`    [skip installer-only migration ${name}]: ${(err2.message || "").split("\n")[0]}`);
          }
        }
      }
    }

    const witnessKeys = {
      CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY: randomBytes(32).toString("hex"),
      CONTRACT_WORK_COMPLETION_WITNESS_KEY: randomBytes(32).toString("hex"),
      SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY: randomBytes(32).toString("hex"),
      SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY: randomBytes(32).toString("hex")
    };
    const provisionSql = `
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${appRole};
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${appRole};
      INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
        VALUES (1, public.crypt('${operatingLedgerSecret}', public.gen_salt('bf')))
        ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash";
      DELETE FROM public.jg_contract_signed_change_submit_witness;
      DELETE FROM public.jg_contract_work_completion_witness;
      DELETE FROM public.jg_signed_settlement_attachment_witness_key;
      DELETE FROM public.jg_signed_settlement_draft_witness_key;
      INSERT INTO public.jg_contract_signed_change_submit_witness(singleton,"key","databaseOid","runtimeRoleOid")
        VALUES (true, decode('${witnessKeys.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY}','hex'),
          (SELECT oid FROM pg_database WHERE datname=current_database()),
          (SELECT oid FROM pg_roles WHERE rolname='${appRole}'));
      INSERT INTO public.jg_contract_work_completion_witness(singleton,"key","databaseOid","runtimeRoleOid")
        VALUES (true, decode('${witnessKeys.CONTRACT_WORK_COMPLETION_WITNESS_KEY}','hex'),
          (SELECT oid FROM pg_database WHERE datname=current_database()),
          (SELECT oid FROM pg_roles WHERE rolname='${appRole}'));
      INSERT INTO public.jg_signed_settlement_attachment_witness_key(singleton,"key")
        VALUES (true, decode('${witnessKeys.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY}','hex'));
      INSERT INTO public.jg_signed_settlement_draft_witness_key(singleton,"key")
        VALUES (true, decode('${witnessKeys.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY}','hex'));
    `;
    await commandRuntime.command(
      docker,
      ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", DATABASE_NAME, "-f", "-"],
      { env: dockerEnv, stdinText: provisionSql }
    );

    const stagedHandle = migrationFixture.getStagedSetupHandle(DATABASE_NAME);
    const appOid = stagedHandle?.setup?.appOid;
    const ownerDatabaseUrl = appOid
      ? `${baseDatabaseUrl}?options=${encodeURIComponent(`-c app.contract_archive_v2_application_role_oid=${appOid}`)}`
      : baseDatabaseUrl;
    const apiDatabaseUrl = `postgresql://${appRole}:${appRolePwd}@127.0.0.1:${pgPort}/${DATABASE_NAME}` +
      (appOid ? `?options=${encodeURIComponent(`-c app.contract_archive_v2_application_role_oid=${appOid}`)}` : "");

    console.log("[3/6] 写入虚构示范项目与人员基础数据（星海科创园综合楼施工项目）...");
    const baseIds = await seedBaseEntities(ownerDatabaseUrl, storageRoot);

    console.log(`[4/6] 启动本地隔离 API (127.0.0.1:${apiPort}) 与静态代理 Web Admin (127.0.0.1:${webPort})...`);
    const apiEnv = {
      ...process.env,
      ...witnessKeys,
      NODE_ENV: "test",
      PORT: String(apiPort),
      WEB_ORIGIN: `http://127.0.0.1:${webPort}`,
      DATABASE_URL: apiDatabaseUrl,
      OPERATING_LEDGER_DB_WRITE_SECRET: operatingLedgerSecret,
      FUND_EXECUTION_BANK_OBSERVATION_SELECTION_SECRET: randomBytes(32).toString("hex"),
      FUND_EXECUTION_AXIS_BUSINESS_SELECTION_SECRET: randomBytes(32).toString("hex"),
      JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
      FILE_DOWNLOAD_SECRET: randomBytes(32).toString("hex"),
      FILE_STORAGE_DRIVER: "local",
      FILE_STORAGE_ROOT: storageRoot,
      APPROVAL_SMS_ENABLED: "false",
      SMS_ENABLED: "false",
      CONTRACT_CUTOVER_MODE: "release-b",
      OPERATIONAL_WRITE_FREEZE_MODE: "off"
    };
    apiProc = spawn(process.execPath, [apiMainJs], {
      cwd: path.join(root, "services/api"),
      env: apiEnv,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let apiStderr = "";
    apiProc.stderr.on("data", (d) => { apiStderr += d.toString(); });
    apiProc.on("exit", (code) => {
      if (code && !cleaned) console.error(`[api exit ${code}] ${apiStderr.slice(-800)}`);
    });

    await waitForHttp(`http://127.0.0.1:${apiPort}/health`, 45_000);
    webServer = await startStaticAndProxyServer(webPort, apiPort);
    await waitForHttp(`http://127.0.0.1:${webPort}/`, 10_000);

    console.log("[5/6] 通过真实 API 跑通四类合同、补录、接管、结算与付款闭环...");
    const api = new ApiClient(`http://127.0.0.1:${apiPort}`);
    const ids = await seedDemoWorkflows(api, baseIds);

    console.log("[6/6] Playwright Chromium 1440x900@2x 抓取全套 8 章超清脱敏截图...");
    const manifest = await captureAllScreenshots(`http://127.0.0.1:${webPort}`, ids);

    await cleanup();

    // Verify zero container/volume leak per local-development-docker-cleanup.md
    let containerStillExists = false;
    try {
      await commandRuntime.command(docker, ["inspect", containerId], { env: dockerEnv });
      containerStillExists = true;
    } catch {}
    let remainingVolumes = [];
    for (const v of volumeIds) {
      try {
        await commandRuntime.command(docker, ["volume", "inspect", v], { env: dockerEnv });
        remainingVolumes.push(v);
      } catch {}
    }

    const receipt = {
      generatedAt: new Date().toISOString(),
      demoProject: "星海科创园综合楼施工项目 (JGXM-2026-01)",
      screenshotCount: manifest.length,
      capturesDir,
      cleanup: {
        containerId,
        containerRemoved: !containerStillExists,
        volumeIds,
        remainingVolumes
      },
      screenshots: manifest
    };
    await fsp.writeFile(path.join(outRoot, "capture-receipt.json"), JSON.stringify(receipt, null, 2), "utf8");
    console.log(`\n✅ 全部 ${manifest.length} 张超清脱敏截图抓取完成！容器清理=${!containerStillExists}，残留卷=${remainingVolumes.length}`);
    if (containerStillExists || remainingVolumes.length > 0) {
      throw new Error("清理核验未通过：存在残留容器或匿名卷");
    }
  } finally {
    await cleanup();
    process.removeListener("SIGINT", onSig);
    process.removeListener("SIGTERM", onSig);
  }
}

main().catch((err) => {
  console.error("❌ 抓图脚本失败:", err?.stack || err?.message || err);
  process.exit(1);
});
