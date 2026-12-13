import { approvalDutyAbsoluteTarget, companyTransferDutyTarget } from "./approval-duty-sms-intent";
import {
  APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE,
  ApprovalSmsService
} from "./approval-sms.service";
import { PrismaService } from "../database/prisma.service";
import {
  inferSmsRouteFromDutyIntent,
  inferSmsRouteFromLegacyLabel,
  resolveSmsDomainFromBusinessType,
  resolveTencentSmsTemplateId,
  type ApprovalSmsDomain
} from "./approval-sms-template-routing";

describe("短信服务边界（不连接真实短信服务）", () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; jest.restoreAllMocks(); });
  function enabled() {
    delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ID;
    delete process.env.APPROVAL_SMS_WEB_ORIGIN;
    Object.assign(process.env, {
      APPROVAL_SMS_ENABLED: "true", APPROVAL_SMS_SECRET_ID: "test-only-id", APPROVAL_SMS_SECRET_KEY: "test-only-key",
      APPROVAL_SMS_APP_ID: "test-app", APPROVAL_SMS_SIGN_NAME: "本地测试", APPROVAL_SMS_TEMPLATE_ID: "test-template", APPROVAL_SMS_GENERIC_TEMPLATE_ID: "generic-test-template", APPROVAL_SMS_REGION: "ap-guangzhou"
    });
    return new ApprovalSmsService();
  }
  it("默认关闭且不发网络请求", async () => {
    delete process.env.APPROVAL_SMS_ENABLED;
    const send = jest.spyOn(global, "fetch");
    expect((await new ApprovalSmsService().send("13800000000", "合同审批", "项目经理")).status).toBe("failed");
    expect(send).not.toHaveBeenCalled();
  });
  it("只在指定手机号获得服务商受理回执后报告已提交，不报告已送达", async () => {
    const service = enabled();
    const send = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: "+8613800000000", SerialNo: "test-receipt" }] } })));
    expect(await service.send("13800000000", "合同审批", "项目经理")).toEqual({ status: "accepted", receipt: "test-receipt", message: "短信已提交发送，送达以运营商结果为准" });
    const [url, input] = send.mock.calls[0];
    expect(url).toBe("https://sms.tencentcloudapi.com");
    expect(JSON.parse(String(input?.body))).toMatchObject({ PhoneNumberSet: ["+8613800000000"], TemplateId: "generic-test-template", TemplateParamSet: [] });
    expect(input?.redirect).toBe("error");
  });
  const detailed = {
    businessLabel: "费用待办", dutyName: "登记实际付款", businessCode: "BX-1",
    scopeName: "合成项目", initiatorName: "经办人", subject: "合成报销", participants: ["收款人", "发起人"],
    amountText: "待确定", totalText: "10.00 元", details: ["材料 6 元", "运费 4 元"],
    targetPath: "/费用与报销/claim-1",
  };

  it.each([false, true])("通用待办模板忽略全部业务字段及旧富模板开关 (%s)", async oldRichEnabled => {
    const service = enabled();
    if (oldRichEnabled) Object.assign(process.env, {
      APPROVAL_SMS_RICH_TEMPLATE_ENABLED: "true", APPROVAL_SMS_RICH_TEMPLATE_ID: "rich-test-template",
      APPROVAL_SMS_WEB_ORIGIN: "https://old.example.test"
    });
    const fetch = jest.spyOn(global, "fetch").mockImplementation(async () => new Response(JSON.stringify({Response: {}})));
    await service.send("13800000000", detailed.businessLabel, detailed.dutyName, detailed.businessCode);
    await service.sendDutyIntent("13800000000", detailed);
    await service.sendDutyIntent("13800000000", {...detailed, targetPath: "https://unexpected.example.test/private"});
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [, input] of fetch.mock.calls) {
      expect(JSON.parse(String(input?.body))).toEqual({
        PhoneNumberSet: ["+8613800000000"], SmsSdkAppId: "test-app", SignName: "本地测试",
        TemplateId: "generic-test-template", TemplateParamSet: []
      });
    }
  });

  it.each(["", "test-template", "rich-test-template"])("缺少通用模板或复用旧模板均不发请求 (%s)", async id => {
    const service = enabled();
    process.env.APPROVAL_SMS_GENERIC_TEMPLATE_ID = id;
    process.env.APPROVAL_SMS_RICH_TEMPLATE_ID = "rich-test-template";
    const fetch = jest.spyOn(global, "fetch").mockRejectedValue(new Error("should never send"));
    expect(service.available()).toBe(false);
    await expect(service.send("13800000000")).resolves.toMatchObject({status: "failed"});
    await expect(service.sendDutyIntent("13800000000", detailed)).resolves.toMatchObject({status: "failed"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: "+8613900000000", SerialNo: "other" }] } },
    { Response: {} }
  ])("不匹配或缺失的回执不能判为成功", async body => {
    const service = enabled();
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify(body)));
    expect((await service.send("13800000000", "合同审批", "项目经理")).status).toBe("unknown");
  });
  it("服务商错误不泄露手机号或原始错误", async () => {
    const service = enabled();
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ Response: { Error: { Message: "sensitive provider detail" } } })));
    const result = await service.send("13800000000", "合同审批", "项目经理");
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).not.toContain("sensitive");
  });
  it("网络超时不重试、不报告失败已确认或成功", async () => {
    const service = enabled();
    const send = jest.spyOn(global, "fetch").mockRejectedValue(new Error("network interrupted"));
    expect((await service.send("13800000000", "合同审批", "项目经理")).status).toBe("unknown");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("配置细分纯文字模板后按业务大类、退回与超期精确路由且仍不传模板参数", async () => {
    const service = enabled();
    Object.assign(process.env, {
      APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "tpl-contract-duty",
      APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID: "tpl-settlement-duty",
      APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: "tpl-payment-duty",
      APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID: "tpl-procurement-duty",
      APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID: "tpl-expense-duty",
      APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID: "tpl-fund-duty",
      APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID: "tpl-contract-rej",
      APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID: "tpl-settlement-rej",
      APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID: "tpl-payment-rej",
      APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID: "tpl-procurement-rej",
      APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID: "tpl-expense-rej",
      APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID: "tpl-fund-rej",
      APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID: "tpl-generic-rej",
      APPROVAL_SMS_TEMPLATE_OVERDUE_ID: "tpl-overdue"
    });
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: "+8613800000000", SerialNo: "ok-1" }] } }))
    );

    await service.send("13800000000", "合同审批", "项目经理");
    await service.send("13800000000", "结算审批", "合同部主管");
    await service.send("13800000000", "付款审批", "财务主管");
    await service.send("13800000000", "零采申请审批", "物资主管");
    await service.send("13800000000", "费用审批", "财务主管");
    await service.send("13800000000", "公司互转审批", "董事长");
    await service.send("13800000000", "员工入职审核", "综合部主管");
    await service.sendDutyIntent("13800000000", { ...detailed, businessLabel: "合同退回修改", dutyName: "修改合同", targetPath: "/合同管理/HT-1" });
    await service.sendForRoute("13800000000", { domain: "settlement", kind: "rejected" });
    await service.sendForRoute("13800000000", { domain: "payment", kind: "rejected" });
    await service.sendForRoute("13800000000", { domain: "procurement", kind: "rejected" });
    await service.sendForRoute("13800000000", { domain: "expense", kind: "rejected" });
    await service.sendForRoute("13800000000", { domain: "fund_ledger", kind: "rejected" });
    await service.sendForRoute("13800000000", { domain: "generic", kind: "rejected" });
    await service.sendOverdue("13800000000");

    const sentTemplates = fetchMock.mock.calls.map(([, init]) => {
      const parsed = JSON.parse(String(init?.body)) as { TemplateId: string; TemplateParamSet: unknown[] };
      expect(parsed.TemplateParamSet).toEqual([]);
      return parsed.TemplateId;
    });
    expect(sentTemplates).toEqual([
      "tpl-contract-duty",
      "tpl-settlement-duty",
      "tpl-payment-duty",
      "tpl-procurement-duty",
      "tpl-expense-duty",
      "tpl-fund-duty",
      "generic-test-template",
      "tpl-contract-rej",
      "tpl-settlement-rej",
      "tpl-payment-rej",
      "tpl-procurement-rej",
      "tpl-expense-rej",
      "tpl-fund-rej",
      "tpl-generic-rej",
      "tpl-overdue"
    ]);
  });

  it("新增 15 条纯文字无变量模板（3 汇总 + 3 岗位细分 + 9 人工催办）全命中且零变量", async () => {
    const service = enabled();
    Object.assign(process.env, {
      APPROVAL_SMS_TEMPLATE_MORNING_DIGEST_ID: "tpl-morning-digest",
      APPROVAL_SMS_TEMPLATE_AFTERNOON_DIGEST_ID: "tpl-afternoon-digest",
      APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID: "tpl-overdue-with-new",
      APPROVAL_SMS_TEMPLATE_PAYMENT_EXECUTION_DUTY_ID: "tpl-pay-exec-duty",
      APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_DUTY_ID: "tpl-seal-archive-duty",
      APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_DUTY_ID: "tpl-onboarding-duty",
      APPROVAL_SMS_TEMPLATE_CONTRACT_REMIND_ID: "tpl-contract-remind",
      APPROVAL_SMS_TEMPLATE_SETTLEMENT_REMIND_ID: "tpl-settlement-remind",
      APPROVAL_SMS_TEMPLATE_PAYMENT_REMIND_ID: "tpl-payment-remind",
      APPROVAL_SMS_TEMPLATE_PROCUREMENT_REMIND_ID: "tpl-procurement-remind",
      APPROVAL_SMS_TEMPLATE_EXPENSE_REMIND_ID: "tpl-expense-remind",
      APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REMIND_ID: "tpl-fund-remind",
      APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_REMIND_ID: "tpl-seal-archive-remind",
      APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_REMIND_ID: "tpl-onboarding-remind",
      APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID: "tpl-generic-remind"
    });
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: "+8613800000000", SerialNo: "ok-new" }] } }))
    );

    await service.sendDigest("13800000000", "morning_digest");
    await service.sendDigest("13800000000", "afternoon_digest");
    await service.sendDigest("13800000000", "overdue_with_new");
    await service.sendForRoute("13800000000", { domain: "payment_execution", kind: "duty" });
    await service.sendForRoute("13800000000", { domain: "seal_archive", kind: "duty" });
    await service.sendForRoute("13800000000", { domain: "employee_onboarding", kind: "duty" });
    await service.sendRemind("13800000000", "contract");
    await service.sendRemind("13800000000", "settlement");
    await service.sendRemind("13800000000", "payment");
    await service.sendRemind("13800000000", "procurement");
    await service.sendRemind("13800000000", "expense");
    await service.sendRemind("13800000000", "fund_ledger");
    await service.sendRemind("13800000000", "seal_archive");
    await service.sendRemind("13800000000", "employee_onboarding");
    await service.sendRemind("13800000000", "generic");

    const sentTemplates = fetchMock.mock.calls.map(([, init]) => {
      const parsed = JSON.parse(String(init?.body)) as { TemplateId: string; TemplateParamSet: unknown[] };
      expect(parsed.TemplateParamSet).toEqual([]);
      return parsed.TemplateId;
    });
    expect(sentTemplates).toEqual([
      "tpl-morning-digest",
      "tpl-afternoon-digest",
      "tpl-overdue-with-new",
      "tpl-pay-exec-duty",
      "tpl-seal-archive-duty",
      "tpl-onboarding-duty",
      "tpl-contract-remind",
      "tpl-settlement-remind",
      "tpl-payment-remind",
      "tpl-procurement-remind",
      "tpl-expense-remind",
      "tpl-fund-remind",
      "tpl-seal-archive-remind",
      "tpl-onboarding-remind",
      "tpl-generic-remind"
    ]);
  });

  it("新增 15 条模板按规格 4.4.3 逐级平滑回退且拒绝复用旧带参模板", () => {
    const baseEnv: NodeJS.ProcessEnv = {
      APPROVAL_SMS_GENERIC_TEMPLATE_ID: "generic-id",
      APPROVAL_SMS_TEMPLATE_ID: "legacy-3",
      APPROVAL_SMS_RICH_TEMPLATE_ID: "legacy-5",
      APPROVAL_SMS_TEMPLATE_OVERDUE_ID: "overdue-id",
      APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: "payment-duty-id",
      APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "contract-duty-id",
      APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID: "generic-remind-id"
    };
    // overdue_with_new -> overdue -> generic
    expect(resolveTencentSmsTemplateId({ domain: "generic", kind: "overdue_with_new" }, baseEnv)).toBe("overdue-id");
    expect(
      resolveTencentSmsTemplateId({ domain: "generic", kind: "overdue_with_new" }, {
        ...baseEnv,
        APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID: "legacy-3",
        APPROVAL_SMS_TEMPLATE_OVERDUE_ID: ""
      })
    ).toBe("generic-id");
    // morning/afternoon_digest -> generic
    expect(resolveTencentSmsTemplateId({ domain: "generic", kind: "morning_digest" }, baseEnv)).toBe("generic-id");
    expect(resolveTencentSmsTemplateId({ domain: "generic", kind: "afternoon_digest" }, baseEnv)).toBe("generic-id");
    // payment_execution -> payment -> generic
    expect(resolveTencentSmsTemplateId({ domain: "payment_execution", kind: "duty" }, baseEnv)).toBe("payment-duty-id");
    expect(
      resolveTencentSmsTemplateId({ domain: "payment_execution", kind: "duty" }, {
        ...baseEnv,
        APPROVAL_SMS_TEMPLATE_PAYMENT_EXECUTION_DUTY_ID: "legacy-5",
        APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: ""
      })
    ).toBe("generic-id");
    // seal_archive -> contract -> generic
    expect(resolveTencentSmsTemplateId({ domain: "seal_archive", kind: "duty" }, baseEnv)).toBe("contract-duty-id");
    // employee_onboarding -> generic
    expect(resolveTencentSmsTemplateId({ domain: "employee_onboarding", kind: "duty" }, baseEnv)).toBe("generic-id");
    // remind(domain) -> generic_remind -> duty(domain) chain -> generic
    expect(resolveTencentSmsTemplateId({ domain: "seal_archive", kind: "remind" }, baseEnv)).toBe("generic-remind-id");
    expect(
      resolveTencentSmsTemplateId({ domain: "seal_archive", kind: "remind" }, {
        ...baseEnv,
        APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID: ""
      })
    ).toBe("contract-duty-id");
    expect(
      resolveTencentSmsTemplateId({ domain: "employee_onboarding", kind: "remind" }, {
        ...baseEnv,
        APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID: ""
      })
    ).toBe("generic-id");
  });

  it("细分模板缺失或复用旧带参模板时按级平滑回退", () => {
    const baseEnv: NodeJS.ProcessEnv = {
      APPROVAL_SMS_GENERIC_TEMPLATE_ID: "generic-id",
      APPROVAL_SMS_TEMPLATE_ID: "legacy-3-param",
      APPROVAL_SMS_RICH_TEMPLATE_ID: "legacy-5-param",
      APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "legacy-3-param",
      APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID: "legacy-5-param",
      APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID: "generic-rej-id"
    };
    // 细分待办复用旧模板 -> 回退通用待办
    expect(resolveTencentSmsTemplateId({ domain: "contract", kind: "duty" }, baseEnv)).toBe("generic-id");
    // 细分退回复用旧模板 -> 先回退通用退回
    expect(resolveTencentSmsTemplateId({ domain: "payment", kind: "rejected" }, baseEnv)).toBe("generic-rej-id");
    // 通用退回也缺失 -> 回退通用待办
    expect(
      resolveTencentSmsTemplateId({ domain: "payment", kind: "rejected" }, {
        ...baseEnv,
        APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID: ""
      })
    ).toBe("generic-id");
    // 超期未配 -> 回退通用待办
    expect(resolveTencentSmsTemplateId({ domain: "generic", kind: "overdue" }, baseEnv)).toBe("generic-id");
  });

  it("业务类型与标签映射到对应业务大类", () => {
    const cases: Array<[string, ApprovalSmsDomain]> = [
      ["contract_version", "contract"],
      ["contract_work_completion", "contract"],
      ["contract_economic_review", "contract"],
      ["settlement", "settlement"],
      ["signed_settlement", "settlement"],
      ["project_settlement_exception_quota", "settlement"],
      ["payment_request", "payment"],
      ["spot_procurement_payment", "payment"],
      ["spot_procurement_version", "procurement"],
      ["general_procurement", "procurement"],
      ["receipt_review", "procurement"],
      ["expense_claim", "expense"],
      ["project_expense_request", "expense"],
      ["fund_execution_case", "fund_ledger"],
      ["company_transfer", "fund_ledger"],
      ["project_financing_quota", "fund_ledger"],
      ["contract_bank_verification", "fund_ledger"],
      ["takeover_review", "fund_ledger"],
      ["registered_payment_execution", "payment_execution"],
      ["spot_payment_execution_duty_notification", "payment_execution"],
      ["expense_claim_funding_duty_notification", "payment_execution"],
      ["contract_seal", "seal_archive"],
      ["contract_archive", "seal_archive"],
      ["settlement_archive", "seal_archive"],
      ["employee_registration", "employee_onboarding"]
    ];
    for (const [businessType, expected] of cases) {
      expect(resolveSmsDomainFromBusinessType(businessType)).toBe(expected);
    }
    expect(inferSmsRouteFromLegacyLabel("零采付款审批", "财务主管")).toEqual({ domain: "payment", kind: "duty" });
    expect(inferSmsRouteFromLegacyLabel("零采申请退回修改", "重新提交")).toEqual({ domain: "procurement", kind: "rejected" });
    expect(inferSmsRouteFromDutyIntent({ ...detailed, dutyName: "修改退回的申请" })).toEqual({ domain: "expense", kind: "rejected" });
  });

  function createPersistentQuotaPrisma() {
    const store = new Map<string, { key: string; hits: number; expiresAt: Date }>();
    const clone = () => new Map(Array.from(store.entries(), ([k, v]) => [k, { ...v }]));
    const prisma = {
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        const snapshot = clone();
        const tx = {
          authRateLimit: {
            upsert: async (args: {
              where: { key: string };
              create: { key: string; hits: number; expiresAt: Date };
              update: { hits: { increment: number } };
            }) => {
              const existing = snapshot.get(args.where.key);
              const next = existing
                ? { ...existing, hits: existing.hits + args.update.hits.increment }
                : { ...args.create };
              snapshot.set(args.where.key, next);
              return { ...next };
            },
            deleteMany: async (args: { where: { expiresAt: { lt: Date } } }) => {
              let count = 0;
              for (const [k, v] of snapshot.entries()) {
                if (v.expiresAt.getTime() < args.where.expiresAt.lt.getTime()) {
                  snapshot.delete(k);
                  count++;
                }
              }
              return { count };
            }
          }
        };
        const result = await fn(tx);
        store.clear();
        for (const [k, v] of snapshot.entries()) store.set(k, v);
        return result;
      },
      authRateLimit: {
        upsert: jest.fn(),
        deleteMany: jest.fn()
      }
    };
    return { store, prisma: prisma as unknown as PrismaService };
  }

  it("单手机号每日上限触发持久化熔断并原子回滚，不发起 fetch", async () => {
    enabled();
    process.env.APPROVAL_SMS_DAILY_PHONE_LIMIT = "2";
    process.env.APPROVAL_SMS_DAILY_GLOBAL_LIMIT = "10";
    const { store, prisma } = createPersistentQuotaPrisma();
    const service = new ApprovalSmsService(prisma);
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { PhoneNumberSet: string[] };
      return new Response(JSON.stringify({
        Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: parsed.PhoneNumberSet[0], SerialNo: "ok" }] }
      }));
    });

    expect((await service.send("13800000001", "合同审批", "项目经理")).status).toBe("accepted");
    expect((await service.send("13800000001", "合同审批", "项目经理")).status).toBe("accepted");
    const blocked = await service.send("13800000001", "合同审批", "项目经理");
    expect(blocked).toEqual({ status: "failed", message: APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE });
    expect((await service.send("13800000002", "合同审批", "项目经理")).status).toBe("accepted");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const rows = Array.from(store.values());
    const globalRow = rows.find(row => row.key.startsWith("approval-sms-global-day:"));
    expect(globalRow?.hits).toBe(3);
  });

  it("全局每日上限跨重启持久化熔断并回滚单号计数，换北京自然日恢复", async () => {
    enabled();
    process.env.APPROVAL_SMS_DAILY_GLOBAL_LIMIT = "2";
    process.env.APPROVAL_SMS_DAILY_PHONE_LIMIT = "30";
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-13T15:59:00.000Z")); // 北京时间 2026-12-13 23:59
    const { store, prisma } = createPersistentQuotaPrisma();
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { PhoneNumberSet: string[] };
      return new Response(JSON.stringify({
        Response: { SendStatusSet: [{ Code: "Ok", PhoneNumber: parsed.PhoneNumberSet[0], SerialNo: "ok" }] }
      }));
    });

    const beforeRestart = new ApprovalSmsService(prisma);
    expect((await beforeRestart.send("13800000011", "合同审批", "项目经理")).status).toBe("accepted");

    // 模拟进程重启后重建服务实例，仍读取同一 PostgreSQL AuthRateLimit 存储
    const afterRestart = new ApprovalSmsService(prisma);
    expect((await afterRestart.send("13800000012", "合同审批", "项目经理")).status).toBe("accepted");

    const blocked = await afterRestart.send("13800000013", "合同审批", "项目经理");
    expect(blocked).toEqual({ status: "failed", message: APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 第 3 个手机号的桶已随全局超限回滚，不应残留 hits=1
    expect(Array.from(store.keys()).filter(k => k.startsWith("approval-sms-phone-day:")).length).toBe(2);

    // 跨过北京时间 00:00 后自然日切分重置额度
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-13T16:01:00.000Z")); // 北京时间 2026-12-14 00:01
    expect((await afterRestart.send("13800000013", "合同审批", "项目经理")).status).toBe("accepted");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("配额异常或配额配置为 0 时故障闭合且不发起 fetch", async () => {
    enabled();
    process.env.APPROVAL_SMS_DAILY_GLOBAL_LIMIT = "0";
    const fetchMock = jest.spyOn(global, "fetch");
    const noDbService = new ApprovalSmsService();
    expect(await noDbService.send("13800000021", "合同审批", "项目经理")).toEqual({
      status: "failed",
      message: APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE
    });

    delete process.env.APPROVAL_SMS_DAILY_GLOBAL_LIMIT;
    const brokenPrisma = {
      $transaction: jest.fn().mockRejectedValue(new Error("db down")),
      authRateLimit: { upsert: jest.fn() }
    } as unknown as PrismaService;
    const brokenService = new ApprovalSmsService(brokenPrisma);
    expect((await brokenService.send("13800000021", "合同审批", "项目经理")).status).toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("互转短信仅接受单一合法单号直达", () => {
  const origin="https://sms.example.test";
  const path=companyTransferDutyTarget("transfer-001");
  expect(approvalDutyAbsoluteTarget(origin,path)).toBe(new URL(path,origin).href);
  for (const invalid of [path+"&extra=1",path+"#fragment",companyTransferDutyTarget("a/b"),companyTransferDutyTarget("")]) {
    expect(approvalDutyAbsoluteTarget(origin,invalid)).toBeNull();
  }
});
