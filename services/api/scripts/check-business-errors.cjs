#!/usr/bin/env node

const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const ts = require("typescript");

const API_ROOT = path.resolve(__dirname, "..");
const SOURCE_ROOT = path.join(API_ROOT, "src");
const ASCII_ONLY = /^[\x00-\x7F]+$/;
const ASCII_FRAGMENT = /^[\x00-\x7F]*$/;
const NEST_EXCEPTION_KINDS = new Set([
  "BadRequestException",
  "ForbiddenException",
  "NotFoundException",
  "UnauthorizedException",
  "InternalServerErrorException"
]);
const EXCEPTION_KINDS = new Set([...NEST_EXCEPTION_KINDS, "Error"]);
const OUTPUT_KINDS = new Set([...EXCEPTION_KINDS, "AmbiguousConstructorAlias"]);

const ALLOWED_INTERNAL_ERRORS = [
  { file: "src/database/seal-retirement-329.native.test-support.ts", kind: "Error", message: "PROJECT_CHAIN_RUNTIME_REQUIRED", expectedOccurrences: 2, reason: "隔离同项目验收的本机运行前置诊断" },
  { file: "src/database/task426-project-chain-callback.test-support.ts", kind: "Error", message: "PROJECT_CHAIN_RESTRICTED_SESSION_REQUIRED", expectedOccurrences: 1, reason: "隔离同项目验收受限连接校验" },
  { file: "src/database/task426-project-chain-callback.test-support.ts", kind: "Error", message: "PROJECT_CHAIN_ACTOR_MISSING", expectedOccurrences: 1, reason: "隔离同项目验收的角色夹具校验" },
  { file: "src/database/task426-project-chain-callback.test-support.ts", kind: "Error", message: "template:[\"PROJECT_CHAIN_\",\"_\",\"\"]", expectedOccurrences: 1, reason: "隔离同项目验收的固定类别诊断" },
  { file: "src/database/task426-project-chain-payment.test-support.ts", kind: "Error", message: "template:[\"PROJECT_CHAIN_PAYMENT_CREATE_STATUS_\",\"\"]", expectedOccurrences: 1, reason: "隔离同项目付款申请的状态断言" },
  { file: "src/database/task426-project-chain-payment.test-support.ts", kind: "Error", message: "PROJECT_CHAIN_PAYMENT_DUTY_MISSING", expectedOccurrences: 1, reason: "隔离同项目付款审批职责断言" },
  { file: "src/database/task426-project-chain-payment.test-support.ts", kind: "Error", message: "template:[\"PROJECT_CHAIN_APPROVAL_\",\"_\",\"\"]", expectedOccurrences: 1, reason: "隔离同项目付款审批状态断言" },
  { file: "src/database/task426-project-chain-payment.test-support.ts", kind: "Error", message: "template:[\"PROJECT_CHAIN_SECOND_PAYMENT_STATUS_\",\"_\",\"\"]", expectedOccurrences: 1, reason: "隔离同项目第二次付款的固定类别诊断" },
  { file: "src/contract-document/builtin-template-parts.ts", kind: "Error", message: "zip", expectedOccurrences: 12, reason: "内置模板 ZIP 识别失败在函数内部转为未识别" },
  { file: "src/contract-document/task12-con18-worker-diagnostic.ts", kind: "Error", message: "TASK12_PRIVATE_WORKER_DIAGNOSTIC", expectedOccurrences: 1, reason: "隔离 CON-18 工作者诊断启动失败，由本地运行器截获" },
  { file: "src/database/registered-payment-ledger-competition-observer.ts", kind: "Error", message: "PG_COMPETITION_LEDGER_EVIDENCE", expectedOccurrences: 1, reason: "隔离付款竞争的账本观察断言" },
  { file: "src/database/registered-payment-public-cash-document.ts", kind: "Error", message: "PUBLIC_CASH_DOCUMENT_CHANGED", expectedOccurrences: 1, reason: "隔离实付样本凭证的一致性校验" },
  { file: "src/database/registered-payment-public-cash-prerequisite.ts", kind: "Error", message: "PUBLIC_CASH_SETTLEMENT_PREREQUISITE", expectedOccurrences: 2, reason: "隔离实付样本结算前置事实的观察断言" },
  { file: "src/database/registered-payment-public-cash-secret.ts", kind: "Error", message: "PUBLIC_CASH_SECRET_SCOPE", expectedOccurrences: 6, reason: "隔离实付运行器密钥作用域的固定诊断标签" },
  { file: "src/database/task12-con18-default-app.ts", kind: "Error", message: "TASK12_DEFAULT_APP_INPUT", expectedOccurrences: 3, reason: "隔离 CON-18 应用初始化和输入保护" },
  { file: "src/database/task12-con18-default-app.ts", kind: "Error", message: "TASK12_DEFAULT_APP_OWNER_OBSERVATION", expectedOccurrences: 2, reason: "隔离 CON-18 所有者观察窗口的边界断言" },
  { file: "src/database/task12-con18-default-app.ts", kind: "Error", message: "TASK12_DEFAULT_APP_OFFICIAL_RUNTIME", expectedOccurrences: 2, reason: "隔离 CON-18 官方工具运行态断言" },
  { file: "src/database/task12-con18-default-http.ts", kind: "Error", message: "TASK12_DEFAULT_HTTP_INPUT", expectedOccurrences: 1, reason: "隔离 CON-18 HTTP 客户端的输入校验" },
  { file: "src/database/task12-con18-round-observer.ts", kind: "Error", message: "TASK12_CON18_OBSERVER_INPUT", expectedOccurrences: 2, reason: "隔离 CON-18 审批轮次观察输入的校验" },
  { file: "src/database/task12-con18-round-observer.ts", kind: "Error", message: "TASK12_CON18_OBSERVER_ROUND", expectedOccurrences: 1, reason: "隔离 CON-18 审批轮次的观察断言" },
  { file: "src/database/task12-queue-draft-private.test-support.ts", kind: "Error", message: "TASK12_PRIVATE_DRAFT_CAPTURE", expectedOccurrences: 1, reason: "隔离草稿诊断捕获的本地启用保护" },
  { file: "src/database/task16-browser-completion-evidence.ts", kind: "Error", message: "TASK398_BROWSER_EVIDENCE_DIR", expectedOccurrences: 1, reason: "隔离浏览器回执目录的文件系统保护" },
  { file: "src/database/task16-browser-completion-evidence.ts", kind: "Error", message: "TASK398_BROWSER_EVIDENCE_IDENTITY", expectedOccurrences: 1, reason: "隔离浏览器回执文件身份的校验" },
  { file: "src/database/task16-real-browser-completion-scope.ts", kind: "Error", message: "TASK398_FIRST_RECONCILIATION_REQUIRED", expectedOccurrences: 1, reason: "隔离浏览器流程首轮核账断言" },
  { file: "src/database/task16-shared-standard-fixture.ts", kind: "Error", message: "TASK398_SYNTHETIC_CREDIT_INPUT", expectedOccurrences: 1, reason: "隔离标准实付样本标识的输入校验" },
  { file: "src/contract-document/contract-body-document.ts", kind: "Error", message: "invalid XML", expectedOccurrences: 1, reason: "正文 XML 解析异常由中文坏请求包装" },
  { file: "src/contract-template/layout-field-mapping.ts", kind: "Error", message: "invalid XML", expectedOccurrences: 1, reason: "来源映射 XML 解析异常由中文坏请求包装" },
  { file: "src/contract-template/layout-template.service.ts", kind: "Error", message: "invalid XML", expectedOccurrences: 1, reason: "版式样式 XML 解析异常由中文坏请求包装" },
  { file: "src/contract-template/template-pdf-physical.test-support.ts", kind: "Error", message: "Actual PDF checks require explicit TEMPLATE_PDF_INSPECTOR_PYTHON and TEMPLATE_PDF_RUNTIME_MANIFEST; no fallback/skip", expectedOccurrences: 1, reason: "隔离 PDF 实物检查的测试诊断" },
  { file: "src/contract-template/template-pdf-physical.test-support.ts", kind: "Error", message: "Actual PDF artifacts require an isolated temporary runtime workspace", expectedOccurrences: 1, reason: "隔离 PDF 实物检查的测试诊断" },
  { file: "src/contract-template/template-pdf-physical.test-support.ts", kind: "Error", message: "template:[\"Actual PDF physical glyph check failed (\",\"); receipt \",\"; \",\"\",\"\"]", expectedOccurrences: 1, reason: "隔离 PDF 实物检查的测试诊断" },
  { file: "src/contract-template/template-pdf-physical.test-support.ts", kind: "Error", message: "template:[\"Actual PDF inspector omitted semantic output; receipt \",\"\"]", expectedOccurrences: 1, reason: "隔离 PDF 实物检查的测试诊断" },
  { file: "src/contract-workbench/contract-draft-aggregate.service.ts", kind: "Error", message: "empty tax rate transport", expectedOccurrences: 1, reason: "默认税率解析异常由中文坏请求包装" },
  { file: "src/fund-account/fund-account.service.ts", kind: "Error", message: "unbalanced reconciliation", expectedOccurrences: 1, reason: "资金核对输入异常由中文坏请求包装" },
  { file: "src/fund-account/fund-account.service.ts", kind: "Error", message: "date-only reconciliation required", expectedOccurrences: 1, reason: "资金核对输入异常由中文坏请求包装" },
  { file: "src/fund-account/testing/fund-account.synthetic-db.ts", kind: "Error", message: "Synthetic correction request evidence missing", expectedOccurrences: 1, reason: "合成资金账适配器边界的测试诊断" },
  { file: "src/fund-account/testing/fund-account.synthetic-db.ts", kind: "Error", message: "Unsupported synthetic roster grouping", expectedOccurrences: 1, reason: "合成资金账适配器边界的测试诊断" },
  { file: "src/fund-account/testing/fund-account.synthetic-db.ts", kind: "Error", message: "synthetic audit persistence failure", expectedOccurrences: 1, reason: "合成资金账适配器边界的测试诊断" },
  { file: "src/fund-account/testing/fund-account.synthetic-db.ts", kind: "Error", message: "Synthetic row not found", expectedOccurrences: 1, reason: "合成资金账适配器边界的测试诊断" },
  { file: "src/fund-account/testing/fund-account.synthetic-db.ts", kind: "Error", message: "Synthetic database received an unexpected SQL boundary query", expectedOccurrences: 1, reason: "合成资金账适配器边界的测试诊断" },
  { file: "src/fund-account/testing/serve-fund-accounts.ts", kind: "Error", message: "Unsupported synthetic role fact", expectedOccurrences: 1, reason: "合成资金账角色注入的测试诊断" },
  { file: "src/payment/registered-payment-impact-reader.ts", kind: "Error", message: "Invalid registered payment impact result", expectedOccurrences: 1, reason: "实付影响读回异常由中文服务不可用响应包装" },
  { file: "src/payment/registered-payment-impact-reader.ts", kind: "Error", message: "Invalid registered payment impact row", expectedOccurrences: 1, reason: "实付影响读回异常由中文服务不可用响应包装" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Unsupported synthetic project-member query field", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Unsupported synthetic project-member query condition", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic payment update requires an existing version", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic history fixture requires its precreated marker", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Unsupported synthetic approval take", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic notification bulk rows require explicit stable identities", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic controlled operating payload missing", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic controlled operating payload shape mismatch", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/payment/testing/registered-payment-execution.synthetic-db.ts", kind: "Error", message: "Synthetic payment adapter received an unexpected SQL execution boundary", expectedOccurrences: 1, reason: "合成实付适配器边界的测试诊断" },
  { file: "src/business-entry-definition/business-entry-create-target.service.ts", kind: "Error", message: "invalid token", expectedOccurrences: 2, reason: "新建目标令牌结构校验的内部哨兵" },
  { file: "src/business-entry-definition/business-entry-create-target.service.ts", kind: "Error", message: "invalid signature", expectedOccurrences: 1, reason: "新建目标令牌签名校验的内部哨兵" },
  { file: "src/business-entry-definition/business-entry-create-target.service.ts", kind: "Error", message: "invalid token lifetime", expectedOccurrences: 1, reason: "新建目标令牌时效校验的内部哨兵" },
  { file: "src/business-entry-definition/business-entry-create-target.service.ts", kind: "Error", message: "target binding mismatch", expectedOccurrences: 1, reason: "新建目标令牌绑定校验的内部哨兵" },
  { file: "src/approval/approval-delegation.service.ts", kind: "Error", message: "Prisma service is required to create approval delegation", expectedOccurrences: 1, reason: "可选依赖注入缺失时的内部构造保护" },
  { file: "src/approval/approval-delegation.service.ts", kind: "Error", message: "Prisma service is required to list approval delegations", expectedOccurrences: 1, reason: "可选依赖注入缺失时的内部查询保护" },
  { file: "src/approval/approval-delegation.service.ts", kind: "Error", message: "Prisma service is required to list active users", expectedOccurrences: 1, reason: "可选依赖注入缺失时的内部查询保护" },
  { file: "src/approval/approval-delegation.service.ts", kind: "Error", message: "Prisma service is required to revoke approval delegation", expectedOccurrences: 1, reason: "可选依赖注入缺失时的内部撤销保护" },
  { file: "src/approval/approval-delegation.service.ts", kind: "Error", message: "Project visibility service is required to scope approval delegation", expectedOccurrences: 1, reason: "项目可见性依赖缺失时的内部保护" },
  { file: "src/approval/approval-form.service.ts", kind: "Error", message: "Prisma and file services are required to generate approval form", expectedOccurrences: 1, reason: "审批单生成依赖缺失时的内部保护" },
  { file: "src/approval/approval-form.service.ts", kind: "Error", message: "Prisma and file services are required to download approval form", expectedOccurrences: 1, reason: "审批单下载依赖缺失时的内部保护" },
  { file: "src/approval/approval-form.service.ts", kind: "Error", message: "Auth service is required to confirm approval form download", expectedOccurrences: 1, reason: "审批单下载认证依赖缺失时的内部保护" },
  { file: "src/approval/approval-form.service.ts", kind: "Error", message: "Prisma service is required to load approval form", expectedOccurrences: 1, reason: "审批单加载依赖缺失时的内部保护" },
  { file: "src/audit/audit.service.ts", kind: "Error", message: "Prisma service is required to list audit logs", expectedOccurrences: 1, reason: "审计查询依赖缺失时的内部保护" },
  { file: "src/audit/audit.service.ts", kind: "Error", message: "Prisma service is required to list file download audit logs", expectedOccurrences: 1, reason: "下载审计查询依赖缺失时的内部保护" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token encoding", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token type", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token structure", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token header", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token payload", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "invalid token signature", expectedOccurrences: 1, reason: "JWT 解析后统一映射中文 401 的内部哨兵" },
  { file: "src/auth/jwt-token.service.ts", kind: "Error", message: "template:[\"\",\" must be set to a non-default production secret\"]", expectedOccurrences: 1, reason: "生产密钥启动配置保护，不进入业务响应" },
  { file: "src/contract/contract-status.service.ts", kind: "Error", message: "template:[\"Invalid contract status transition: \",\" -> \",\"\"]", expectedOccurrences: 1, reason: "状态机不可达转换的内部诊断" },
  { file: "src/contract-bill/contract-bill-excel.service.ts", kind: "Error", message: "invalid expression", expectedOccurrences: 1, reason: "公式解析后转换为中文预检问题的内部哨兵" },
  { file: "src/contract-bill/contract-bill-excel.service.ts", kind: "Error", message: "unbalanced parentheses", expectedOccurrences: 1, reason: "公式解析后转换为中文预检问题的内部哨兵" },
  { file: "src/contract-bill/contract-bill-excel.service.ts", kind: "Error", message: "unexpected token", expectedOccurrences: 1, reason: "公式解析后转换为中文预检问题的内部哨兵" },
  { file: "src/contract-bill/contract-bill-excel.service.ts", kind: "Error", message: "trailing tokens", expectedOccurrences: 1, reason: "公式解析后转换为中文预检问题的内部哨兵" },
  { file: "src/contract-bill/contract-bill-excel.service.ts", kind: "Error", message: "not JSON", expectedOccurrences: 1, reason: "JSON 兼容解析分支的内部控制流哨兵" },
  { file: "src/contract-bill/contract-bill.service.ts", kind: "Error", message: "not JSON", expectedOccurrences: 1, reason: "JSON 兼容解析分支的内部控制流哨兵" },
  { file: "src/contract-document/pdf-normalizer.ts", kind: "Error", message: "Invalid PNG", expectedOccurrences: 1, reason: "图片解析后由上层固定中文包装的内部哨兵" },
  { file: "src/contract-document/pdf-normalizer.ts", kind: "Error", message: "Invalid JPEG", expectedOccurrences: 4, reason: "图片解析后由上层固定中文包装的内部哨兵" },
  { file: "src/contract-takeover/dto/precheck-contract-takeover-import.dto.ts", kind: "Error", message: "invalid import row", expectedOccurrences: 2, reason: "接管导入 DTO 反射失败后固定中文降级的内部哨兵" },
  { file: "src/contract-workbench/contract-mutation-authority.ts", kind: "Error", message: "CONTRACT_MUTATION_AUTHORITY_OVERLAP", expectedOccurrences: 1, reason: "合同 mutation authority 规则重叠时的 fail-closed 内部不变量" },
  { file: "src/contract-workbench/contract-workbench.service.ts", kind: "Error", message: "Unreachable checkpoint transaction retry state", expectedOccurrences: 1, reason: "检查点事务重试耗尽后的不可达内部状态" },
  { file: "src/file/file.service.ts", kind: "Error", message: "not-directory", expectedOccurrences: 1, reason: "私有目录类型检查后固定中文包装的内部哨兵" },
  { file: "src/file/file.service.ts", kind: "Error", message: "template:[\"\",\" is required for COS private storage\"]", expectedOccurrences: 1, reason: "COS 启动配置保护，不进入业务响应" },
  { file: "src/file/file.service.ts", kind: "Error", message: "FILE_DOWNLOAD_SECRET must be set to a non-default secret", expectedOccurrences: 1, reason: "下载密钥启动配置保护，不进入业务响应" },
  { file: "src/file/versioned-object-storage.ts", kind: "Error", message: "template:[\"\",\" is required for versioned COS operations\"]", expectedOccurrences: 1, reason: "版本化 COS 启动配置保护，不进入业务响应" },
  { file: "src/project/project-affiliate-business.service.ts", kind: "Error", message: "Auth service is required to confirm affiliate business fact", expectedOccurrences: 1, reason: "挂靠外部事实认证依赖缺失时的内部保护" },
  { file: "src/project/project-affiliate-company-contract.service.ts", kind: "Error", message: "Auth service is required to confirm affiliate-company contract", expectedOccurrences: 1, reason: "挂靠企业线下合同认证依赖缺失时的内部保护" },
  { file: "src/project/project.controller.ts", kind: "Error", message: "Affiliate business fact service is not available", expectedOccurrences: 1, reason: "挂靠外部事实可选模块缺失时的内部构造保护" },
  { file: "src/project/project.controller.ts", kind: "Error", message: "Affiliate-company contract service is not available", expectedOccurrences: 1, reason: "挂靠企业线下合同可选模块缺失时的内部构造保护" },
  { file: "src/project/project.controller.ts", kind: "Error", message: "Project operating profile service is not available", expectedOccurrences: 1, reason: "项目经营档案可选模块缺失时的内部构造保护" },
  { file: "src/project/project.service.ts", kind: "Error", message: "Auth service is required to confirm upstream fund fact", expectedOccurrences: 1, reason: "上游资金事实认证依赖缺失时的内部保护" },
  { file: "src/project/project.service.ts", kind: "Error", message: "Auth service is required to confirm upstream settlement", expectedOccurrences: 1, reason: "对上结算认证依赖缺失时的内部保护" },
  { file: "src/project/project.service.ts", kind: "Error", message: "Auth service is required to confirm project owner contract", expectedOccurrences: 1, reason: "业主主合同认证依赖缺失时的内部保护" },
  { file: "src/project/project.service.ts", kind: "Error", message: "Auth service is required to review settlement exception quota", expectedOccurrences: 1, reason: "结算例外额度认证依赖缺失时的内部保护" },
  { file: "src/project/project.service.ts", kind: "Error", message: "Auth service is required to review project financing quota", expectedOccurrences: 1, reason: "融资额度认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "Auth service is required to confirm project expense attachment download", expectedOccurrences: 1, reason: "支出附件下载认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "File service is required to create project expense attachment download ticket", expectedOccurrences: 1, reason: "支出附件下载文件依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "Auth service is required to confirm project expense approval PDF download", expectedOccurrences: 1, reason: "支出审批单下载认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "File service is required to create project expense approval PDF download ticket", expectedOccurrences: 1, reason: "支出审批单下载文件依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "Auth service is required to confirm project expense execution", expectedOccurrences: 1, reason: "支出实付认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "Auth service is required to confirm project expense purchase execution", expectedOccurrences: 1, reason: "采购执行认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "Auth service is required to confirm project expense purchase receipt", expectedOccurrences: 1, reason: "采购收货认证依赖缺失时的内部保护" },
  { file: "src/project-expense/project-expense.service.ts", kind: "Error", message: "File service is required to generate project expense finance PDF", expectedOccurrences: 1, reason: "支出财务 PDF 文件依赖缺失时的内部保护" }
];

function isExcludedTypeScriptFile(fileName) {
  return (
    !fileName.endsWith(".ts") ||
    fileName.endsWith(".d.ts") ||
    /\.(spec|test)\.ts$/.test(fileName)
  );
}

function listTypeScriptFiles(root) {
  const files = [];
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (!isExcludedTypeScriptFile(entry.name)) {
        files.push(absolute);
      }
    }
  }
  walk(root);
  return files.sort();
}

function unwrapExpression(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function expressionBranches(node) {
  const value = unwrapExpression(node);
  if (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.CommaToken
  ) {
    return expressionBranches(value.right);
  }
  if (ts.isConditionalExpression(value)) {
    return [
      ...expressionBranches(value.whenTrue),
      ...expressionBranches(value.whenFalse)
    ];
  }
  return [value];
}

function staticAsciiAtomicCandidate(value) {
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    return ASCII_FRAGMENT.test(value.text)
      ? [
          {
            node: value,
            message: value.text,
            composable: true,
            reportable: value.text.length > 0
          }
        ]
      : [];
  }
  if (ts.isTemplateExpression(value)) {
    const fragments = [
      value.head.text,
      ...value.templateSpans.map((span) => span.literal.text)
    ];
    return fragments.every((fragment) => ASCII_FRAGMENT.test(fragment))
      ? [
          {
            node: value,
            message: `template:${JSON.stringify(fragments)}`,
            composable: false,
            reportable: true
          }
        ]
      : [];
  }
  if (ts.isBinaryExpression(value)) {
    if (value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = staticAsciiCandidates(value.left);
      const right = staticAsciiCandidates(value.right);
      if (
        left.length > 0 &&
        right.length > 0 &&
        left.every((candidate) => candidate.composable) &&
        right.every((candidate) => candidate.composable)
      ) {
        return left.flatMap((leftCandidate) =>
          right.flatMap((rightCandidate) => {
            const message = `${leftCandidate.message}${rightCandidate.message}`;
            return ASCII_FRAGMENT.test(message)
              ? [
                  {
                    node: value,
                    message,
                    composable: true,
                    reportable: message.length > 0
                  }
                ]
              : [];
          })
        );
      }
      const leftFragments = left.length > 0 ? left : [null];
      const rightFragments = right.length > 0 ? right : [null];
      return leftFragments.flatMap((leftCandidate) =>
        rightFragments.flatMap((rightCandidate) => {
          if (!leftCandidate?.reportable && !rightCandidate?.reportable) return [];
          return [
            {
              node: value,
              message: `concat-fragment:${JSON.stringify([
                leftCandidate?.message ?? null,
                rightCandidate?.message ?? null
              ])}`,
              composable: false,
              reportable: true
            }
          ];
        })
      );
    }
    return [];
  }
  return [];
}

function staticAsciiCandidates(node) {
  return expressionBranches(node).flatMap(staticAsciiAtomicCandidate);
}

function staticAsciiMessage(node) {
  const candidates = staticAsciiCandidates(node).filter(
    (candidate) => candidate.reportable
  );
  return candidates.length === 1 ? candidates[0].message : null;
}

function collectStaticCandidates(node, addFinding) {
  const candidates = staticAsciiCandidates(node).filter(
    (candidate) => candidate.reportable
  );
  for (const candidate of candidates) {
    addFinding(candidate.node, candidate.message);
  }
  return candidates.length > 0;
}

function staticComposableStrings(node) {
  return [
    ...new Set(
      staticAsciiCandidates(node)
        .filter((candidate) => candidate.composable)
        .map((candidate) => candidate.message)
    )
  ];
}

function propertyNames(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
    return [node.text];
  }
  if (ts.isComputedPropertyName(node)) {
    return staticComposableStrings(node.expression);
  }
  return [];
}

function collectStaticValues(node, addFinding) {
  for (const value of expressionBranches(node)) {
    if (collectStaticCandidates(value, addFinding)) continue;
    if (ts.isArrayLiteralExpression(value)) {
      for (const element of value.elements) {
        collectStaticValues(
          ts.isSpreadElement(element) ? element.expression : element,
          addFinding
        );
      }
      continue;
    }
    if (ts.isObjectLiteralExpression(value)) {
      for (const property of value.properties) {
        if (ts.isPropertyAssignment(property)) {
          collectStaticValues(property.initializer, addFinding);
        } else if (ts.isSpreadAssignment(property)) {
          collectStaticValues(property.expression, addFinding);
        }
      }
    }
  }
}

function collectObjectMessages(node, addFinding) {
  for (const value of expressionBranches(node)) {
    if (ts.isArrayLiteralExpression(value)) {
      for (const element of value.elements) {
        collectObjectMessages(
          ts.isSpreadElement(element) ? element.expression : element,
          addFinding
        );
      }
      continue;
    }
    if (!ts.isObjectLiteralExpression(value)) continue;
    for (const property of value.properties) {
      if (ts.isSpreadAssignment(property)) {
        collectObjectMessages(property.expression, addFinding);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) continue;
      const names = propertyNames(property.name);
      if (names.some((name) => name === "message" || name === "errors")) {
        collectStaticValues(property.initializer, addFinding);
      } else {
        collectObjectMessages(property.initializer, addFinding);
      }
    }
  }
}

function collectDirectMessages(node, addFinding) {
  for (const value of expressionBranches(node)) {
    if (collectStaticCandidates(value, addFinding)) continue;
    if (ts.isArrayLiteralExpression(value)) {
      for (const element of value.elements) {
        collectDirectMessages(
          ts.isSpreadElement(element) ? element.expression : element,
          addFinding
        );
      }
      continue;
    }
    collectObjectMessages(value, addFinding);
  }
}

function addAliasCandidate(aliases, name, kind) {
  const candidates = aliases.get(name) ?? new Set();
  const sizeBefore = candidates.size;
  candidates.add(kind);
  aliases.set(name, candidates);
  return candidates.size !== sizeBefore;
}

function importedExceptionBindings(sourceFile) {
  const aliases = new Map([["Error", new Set(["Error"])]]);
  const aliasLines = new Map();
  const namespaces = new Set();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !(
        statement.moduleSpecifier.text === "@nestjs/common" ||
        statement.moduleSpecifier.text.startsWith("@nestjs/common/")
      )
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const importedName = element.propertyName?.text ?? element.name.text;
        if (NEST_EXCEPTION_KINDS.has(importedName)) {
          addAliasCandidate(aliases, element.name.text, importedName);
          aliasLines.set(
            element.name.text,
            sourceFile.getLineAndCharacterOfPosition(element.getStart(sourceFile)).line + 1
          );
        }
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    }
  }
  return { aliases, aliasLines, namespaces };
}

function namespaceConstructorKinds(node, bindings) {
  const target = unwrapExpression(node);
  if (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(unwrapExpression(target.expression)) &&
    bindings.namespaces.has(unwrapExpression(target.expression).text) &&
    NEST_EXCEPTION_KINDS.has(target.name.text)
  ) {
    return new Set([target.name.text]);
  }
  if (
    ts.isElementAccessExpression(target) &&
    ts.isIdentifier(unwrapExpression(target.expression)) &&
    bindings.namespaces.has(unwrapExpression(target.expression).text) &&
    target.argumentExpression
  ) {
    const kinds = new Set();
    for (const name of staticComposableStrings(target.argumentExpression)) {
      if (NEST_EXCEPTION_KINDS.has(name)) kinds.add(name);
    }
    return kinds;
  }
  return new Set();
}

function constructorCandidates(node, bindings) {
  const candidates = new Set();
  for (const target of expressionBranches(node)) {
    if (ts.isIdentifier(target)) {
      for (const kind of bindings.aliases.get(target.text) ?? []) {
        candidates.add(kind);
      }
      continue;
    }
    for (const kind of namespaceConstructorKinds(target, bindings)) {
      candidates.add(kind);
    }
  }
  return candidates;
}

function collectConstructorBindings(sourceFile) {
  const bindings = importedExceptionBindings(sourceFile);
  const declarations = [];
  function collect(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      declarations.push({
        name: node.name.text,
        initializer: node.initializer,
        line: sourceFile.getLineAndCharacterOfPosition(node.name.getStart(sourceFile)).line + 1
      });
      if (!bindings.aliasLines.has(node.name.text)) {
        bindings.aliasLines.set(node.name.text, declarations.at(-1).line);
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(sourceFile);

  for (let pass = 0; pass <= declarations.length; pass += 1) {
    let changed = false;
    for (const declaration of declarations) {
      for (const kind of constructorCandidates(declaration.initializer, bindings)) {
        changed = addAliasCandidate(bindings.aliases, declaration.name, kind) || changed;
      }
    }
    if (!changed) break;
  }

  const diagnostics = [];
  for (const [name, candidates] of bindings.aliases) {
    if (candidates.size > 1) {
      diagnostics.push({
        line: bindings.aliasLines.get(name) ?? 1,
        kind: "AmbiguousConstructorAlias",
        message: name
      });
    }
  }
  return { bindings, diagnostics };
}

function scanSourceTree(sourceRoot, baseDir = path.dirname(sourceRoot)) {
  const findings = [];
  const diagnostics = [];
  const files = listTypeScriptFiles(sourceRoot);
  for (const absoluteFile of files) {
    const source = fs.readFileSync(absoluteFile, "utf8");
    const sourceFile = ts.createSourceFile(
      absoluteFile,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    const constructorBindings = collectConstructorBindings(sourceFile);
    const bindings = constructorBindings.bindings;
    const relativeFile = path.relative(baseDir, absoluteFile).split(path.sep).join("/");
    for (const diagnostic of constructorBindings.diagnostics) {
      diagnostics.push({ ...diagnostic, file: relativeFile });
    }
    function visit(node) {
      if (ts.isThrowStatement(node) && node.expression) {
        const expression = unwrapExpression(node.expression);
        if (ts.isNewExpression(expression)) {
          const constructorKinds = constructorCandidates(
            expression.expression,
            bindings
          );
          const constructorTarget = unwrapExpression(expression.expression);
          if (
            constructorKinds.size > 1 &&
            !ts.isIdentifier(constructorTarget)
          ) {
            diagnostics.push({
              file: relativeFile,
              line:
                sourceFile.getLineAndCharacterOfPosition(
                  expression.expression.getStart(sourceFile)
                ).line + 1,
              kind: "AmbiguousConstructorAlias",
              message: "constructor-expression"
            });
          }
          const kind =
            constructorKinds.size === 1
              ? constructorKinds.values().next().value
              : null;
          if (kind) {
            const addFinding = (messageNode, message) => {
              const location = sourceFile.getLineAndCharacterOfPosition(
                messageNode.getStart(sourceFile)
              );
              findings.push({
                file: relativeFile,
                line: location.line + 1,
                kind,
                message
              });
            };
            for (const argument of expression.arguments ?? []) {
              collectDirectMessages(argument, addFinding);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sourceFile);
  }
  return { files, findings, diagnostics };
}

function findingKey(value) {
  return `${value.file}\u0000${value.kind}\u0000${value.message}`;
}

function evaluateFindings(findings, allowlist) {
  const errors = [];
  const actual = new Map();
  for (const finding of findings) {
    const key = findingKey(finding);
    const current = actual.get(key) ?? { ...finding, occurrences: 0, lines: [] };
    current.occurrences += 1;
    current.lines.push(finding.line);
    actual.set(key, current);
  }

  const allowed = new Map();
  const expectedKeys = ["expectedOccurrences", "file", "kind", "message", "reason"];
  for (const entry of allowlist) {
    const keys = Object.keys(entry).sort();
    const hasExactShape = JSON.stringify(keys) === JSON.stringify(expectedKeys);
    const hasValidValues =
      typeof entry.file === "string" &&
      entry.file.startsWith("src/") &&
      !/[?*\[\]]/.test(entry.file) &&
      EXCEPTION_KINDS.has(entry.kind) &&
      typeof entry.message === "string" &&
      ASCII_ONLY.test(entry.message) &&
      Number.isInteger(entry.expectedOccurrences) &&
      entry.expectedOccurrences > 0 &&
      typeof entry.reason === "string" &&
      entry.reason.trim().length > 0;
    if (!hasExactShape || !hasValidValues) {
      errors.push({ type: "invalid_allow_entry", entry });
      continue;
    }
    const key = findingKey(entry);
    if (allowed.has(key)) {
      errors.push({ type: "duplicate_allow_entry", entry });
      continue;
    }
    allowed.set(key, entry);
  }

  for (const [key, finding] of actual) {
    const entry = allowed.get(key);
    if (!entry) {
      errors.push({ type: "unallowed", finding });
    } else if (finding.occurrences !== entry.expectedOccurrences) {
      errors.push({ type: "count_mismatch", finding, entry });
    }
  }
  for (const [key, entry] of allowed) {
    if (!actual.has(key)) errors.push({ type: "stale_allow_entry", entry });
  }
  return errors;
}

function evaluateScan(result, allowlist) {
  return [
    ...(result.diagnostics ?? []).map((diagnostic) => ({
      type: "ambiguous_constructor_alias",
      diagnostic
    })),
    ...evaluateFindings(result.findings, allowlist)
  ];
}

function safeOutputFile(value) {
  if (typeof value !== "string") return "src/<invalid-file>";
  const normalized = value.split(path.sep).join("/");
  if (
    !normalized.startsWith("src/") ||
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").includes("..") ||
    !/^src\/[A-Za-z0-9._/-]+$/.test(normalized)
  ) {
    return "src/<invalid-file>";
  }
  return normalized;
}

function safeOutputLine(value) {
  const text = String(value);
  return /^\d+(,\d+)*$/.test(text) ? text : "-";
}

function describeValue(value, line = "-") {
  const message = typeof value?.message === "string" ? value.message : "";
  const fingerprint = crypto
    .createHash("sha256")
    .update(message)
    .digest("hex")
    .slice(0, 12);
  const kind = OUTPUT_KINDS.has(value?.kind) ? value.kind : "UnknownException";
  return `${safeOutputFile(value?.file)}:${safeOutputLine(line)} ${kind} sha256:${fingerprint} length=${message.length}`;
}

function formatErrors(errors) {
  return errors.map((error) => {
    if (error.type === "ambiguous_constructor_alias") {
      return `${describeValue(error.diagnostic, error.diagnostic.line)} 构造器别名映射存在冲突`;
    }
    if (error.type === "unallowed") {
      return `${describeValue(error.finding, error.finding.line)} 未在允许清单中`;
    }
    if (error.type === "count_mismatch") {
      return `${describeValue(error.finding, error.finding.lines.join(","))} 出现次数 ${error.finding.occurrences}，允许清单要求 ${error.entry.expectedOccurrences}`;
    }
    if (error.type === "stale_allow_entry") {
      return `${describeValue(error.entry)} 允许清单已失效`;
    }
    if (error.type === "duplicate_allow_entry") {
      return `${describeValue(error.entry)} 允许清单重复`;
    }
    return `${describeValue(error.entry)} 允许清单字段必须精确为 file/kind/message/expectedOccurrences/reason`;
  });
}

function run() {
  const result = scanSourceTree(SOURCE_ROOT, API_ROOT);
  const errors = evaluateScan(result, ALLOWED_INTERNAL_ERRORS);
  if (errors.length) {
    console.error("英文业务错误检查失败：");
    for (const line of formatErrors(errors)) console.error(`- ${line}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `英文业务错误检查通过：扫描 ${result.files.length} 个生产 TypeScript 文件，精确允许 ${result.findings.length} 处内部英文哨兵。`
  );
}

module.exports = {
  ALLOWED_INTERNAL_ERRORS,
  evaluateScan,
  evaluateFindings,
  formatErrors,
  scanSourceTree,
  staticAsciiMessage
};

if (require.main === module) run();
