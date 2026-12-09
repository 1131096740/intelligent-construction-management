#!/usr/bin/env node
/**
 * 《建工智管 · 合同部实战操作指南》A4 竖版矢量高清 PDF 生成器（#631）
 *
 * - 读取 `manual-chapters.md` + `generated/captures/*.png`（26 张 2x Retina 脱敏真实界面截图）
 * - 注入 4 张高清晰度内联矢量 SVG 架构/流程图 + 角色分工徽章 + 封面 + 目录 + 独立一页工位速查卡
 * - 使用 Playwright Chromium `page.pdf()` 输出可检索矢量中文 PDF，同时渲染每页预览 PNG 供视觉质检
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const trainingDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(trainingDir, "../../..");
const manualMdPath = path.join(trainingDir, "manual-chapters.md");
const capturesDir = path.join(trainingDir, "generated", "captures");
const outputDir = path.join(trainingDir, "output");
const previewDir = path.join(trainingDir, "generated", "pdf-preview");
const outputPdfPath = path.join(outputDir, "建工智管-合同部实战操作指南.pdf");
const outputHtmlPath = path.join(trainingDir, "generated", "manual-print.html");

const require = createRequire(import.meta.url);
const { chromium } = require(
  require.resolve("playwright-core", {
    paths: [path.join(repoRoot, "apps/web-admin"), path.join(repoRoot, "services/api"), repoRoot]
  })
);
const { PDFDocument } = require(
  require.resolve("pdf-lib", {
    paths: [path.join(repoRoot, "services/api"), repoRoot]
  })
);

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderRolePills(html) {
  const pillMap = [
    ["【专员做】", "role-pill role-pill--staff", "专员做"],
    ["【主管审】", "role-pill role-pill--director", "主管审"],
    ["【双人配合】", "role-pill role-pill--collab", "双人配合"],
    ["【财务核对】", "role-pill role-pill--finance", "财务核对"],
    ["【综合部用印】", "role-pill role-pill--seal", "综合部用印"],
    ["【全员查阅】", "role-pill role-pill--all", "全员查阅"],
    ["【主管审 / 各职能审批】", "role-pill role-pill--director", "主管审 · 各职能并行"],
    ["【综合部用印 + 双人配合】", "role-pill role-pill--seal", "综合部用印 + 双人配合"],
    ["【双人配合 / 主管审】", "role-pill role-pill--collab", "双人配合 / 主管审"],
    ["【专员做 / 主管审】", "role-pill role-pill--collab", "专员做 / 主管审"],
    ["【专员做 → 主管审】", "role-pill role-pill--collab", "专员做 → 主管审"],
    ["【专员做 → 多级审】", "role-pill role-pill--director", "专员做 → 多级审"],
    ["【专员做 → 三职责并行确认】", "role-pill role-pill--collab", "专员做 → 三职责并行确认"],
    ["【专员做 → 财务核对 → 主管审】", "role-pill role-pill--finance", "专员做 → 财务核对 → 主管审"],
    ["【专员做 → 主管审第 4 节点】", "role-pill role-pill--director", "专员做 → 主管审第 4 节点"]
  ];
  let out = html;
  // Sort longest match first so compound tags replace cleanly
  pillMap.sort((a, b) => b[0].length - a[0].length);
  for (const [token, cls, label] of pillMap) {
    out = out.split(token).join(`<span class="${cls}">${label}</span>`);
  }
  return out;
}

function formatInline(raw) {
  let text = escapeHtml(raw);
  // Protect inline code spans first so asterisks inside `字段*` never break bold/italic matching!
  const codeSpans = [];
  text = text.replace(/`([^`]+)`/g, (_m, code) => {
    const token = `\uE000CODE${codeSpans.length}\uE001`;
    codeSpans.push(`<code>${code}</code>`);
    return token;
  });
  // Bold + italic
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  // Bold
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic (avoid matching inside HTML tags or underscores)
  text = text.replace(/(^|[\s（(])\*([^*]+)\*(?=[\s）)，。；：!！?？]|$)/g, "$1<em>$2</em>");
  // Restore code spans
  text = text.replace(/\uE000CODE(\d+)\uE001/g, (_m, idx) => codeSpans[Number(idx)]);
  // Status symbols
  text = text.replace(/✅/g, '<span class="sym sym--yes">✓</span>');
  text = text.replace(/❌/g, '<span class="sym sym--no">✕</span>');
  return renderRolePills(text);
}

// ============================================================
// 4 High-Precision Vector SVG Diagrams (Crisp at any zoom!)
// ============================================================
const SVG_DIAGRAMS = {
  four_contracts_map: `
  <figure class="diagram-card">
    <div class="diagram-card__head">
      <span class="diagram-badge">架构图 1-1</span>
      <span class="diagram-title">四类合同主体边界、财务口径与三大入口映射图</span>
    </div>
    <svg viewBox="0 0 860 328" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif">
      <defs>
        <marker id="arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#0052D9"/>
        </marker>
        <marker id="arr-slate" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B"/>
        </marker>
      </defs>
      <rect x="0" y="0" width="860" height="328" rx="10" fill="#F8FAFC"/>
      <!-- Top Row: 4 Contract Categories -->
      <!-- 1. 表内合同 -->
      <rect x="16" y="14" width="196" height="172" rx="8" fill="#FFFFFF" stroke="#0052D9" stroke-width="1.6"/>
      <rect x="16" y="14" width="196" height="32" rx="8" fill="#0052D9"/>
      <rect x="16" y="34" width="196" height="12" fill="#0052D9"/>
      <text x="114" y="35" text-anchor="middle" fill="#FFFFFF" font-size="13" font-weight="700">1. 表内合同（HT-）</text>
      <text x="114" y="66" text-anchor="middle" fill="#0F172A" font-size="12" font-weight="700">我方公司 ↔ 下游单位</text>
      <line x1="28" y1="76" x2="200" y2="76" stroke="#E2E8F0"/>
      <text x="28" y="96" fill="#334155" font-size="11">• 计入项目下游成本</text>
      <text x="28" y="114" fill="#334155" font-size="11">• 须综合部盖我方公章</text>
      <text x="28" y="132" fill="#334155" font-size="11">• 归档自动建下游档案</text>
      <rect x="28" y="146" width="172" height="28" rx="5" fill="#EFF6FF"/>
      <text x="114" y="164" text-anchor="middle" fill="#1D4ED8" font-size="10.5" font-weight="600">我方出纳正常付款执行</text>

      <!-- 2. 表外合同 -->
      <rect x="226" y="14" width="196" height="172" rx="8" fill="#FFFFFF" stroke="#D97706" stroke-width="1.6"/>
      <rect x="226" y="14" width="196" height="32" rx="8" fill="#D97706"/>
      <rect x="226" y="34" width="196" height="12" fill="#D97706"/>
      <text x="324" y="35" text-anchor="middle" fill="#FFFFFF" font-size="13" font-weight="700">2. 表外合同（BW-）</text>
      <text x="324" y="66" text-anchor="middle" fill="#0F172A" font-size="12" font-weight="700">施工企业 ↔ 下游单位</text>
      <line x1="238" y1="76" x2="410" y2="76" stroke="#E2E8F0"/>
      <text x="238" y="96" fill="#334155" font-size="11">• 计入项目下游成本</text>
      <text x="238" y="114" fill="#059669" font-size="11" font-weight="600">• 免我方综合部用印</text>
      <text x="238" y="132" fill="#334155" font-size="11">• 生效自动建下游档案</text>
      <rect x="238" y="146" width="172" height="28" rx="5" fill="#FEF3C7"/>
      <text x="324" y="164" text-anchor="middle" fill="#B45309" font-size="10.5" font-weight="700">拦截我方出纳 · 走付款需求</text>

      <!-- 3. 对上合同 -->
      <rect x="436" y="14" width="196" height="172" rx="8" fill="#FFFFFF" stroke="#7C3AED" stroke-width="1.6"/>
      <rect x="436" y="14" width="196" height="32" rx="8" fill="#7C3AED"/>
      <rect x="436" y="34" width="196" height="12" fill="#7C3AED"/>
      <text x="534" y="35" text-anchor="middle" fill="#FFFFFF" font-size="13" font-weight="700">3. 对上合同（DS-）</text>
      <text x="534" y="66" text-anchor="middle" fill="#0F172A" font-size="12" font-weight="700">施工企业 ↔ 我方公司</text>
      <line x1="448" y1="76" x2="620" y2="76" stroke="#E2E8F0"/>
      <text x="448" y="96" fill="#334155" font-size="11">• 内部往来 · 单独小计</text>
      <text x="448" y="114" fill="#334155" font-size="11">• 须综合部盖我方公章</text>
      <text x="448" y="132" fill="#334155" font-size="11">• 不入下游成本与档案</text>
      <rect x="448" y="146" width="172" height="28" rx="5" fill="#FEF2F2"/>
      <text x="534" y="164" text-anchor="middle" fill="#DC2626" font-size="10.5" font-weight="700">✕ 严禁发起任何对外付款</text>

      <!-- 4. 业主主合同 -->
      <rect x="646" y="14" width="198" height="172" rx="8" fill="#FFFFFF" stroke="#059669" stroke-width="1.6"/>
      <rect x="646" y="14" width="198" height="32" rx="8" fill="#059669"/>
      <rect x="646" y="34" width="198" height="12" fill="#059669"/>
      <text x="745" y="35" text-anchor="middle" fill="#FFFFFF" font-size="13" font-weight="700">4. 业主主合同（纸面号）</text>
      <text x="745" y="66" text-anchor="middle" fill="#0F172A" font-size="12" font-weight="700">业主单位 ↔ 施工企业</text>
      <line x1="658" y1="76" x2="832" y2="76" stroke="#E2E8F0"/>
      <text x="658" y="96" fill="#334155" font-size="11">• 总包额与超额预警基准</text>
      <text x="658" y="114" fill="#334155" font-size="11">• 支持登记增减补充协议</text>
      <text x="658" y="132" fill="#334155" font-size="11">• 不并入下游合同总额</text>
      <rect x="658" y="146" width="174" height="28" rx="5" fill="#ECFDF5"/>
      <text x="745" y="164" text-anchor="middle" fill="#047857" font-size="10.5" font-weight="700">铁律：绝不属于对上合同！</text>

      <!-- Bottom Row: 3 Symmetrical Entry Doors -->
      <text x="18" y="212" fill="#0F294A" font-size="12" font-weight="700">合同工作台顶部三大对称入口（按「是否已签 + 是否有历史结/收付款」一眼选对）：</text>

      <rect x="16" y="224" width="268" height="88" rx="8" fill="#EFF6FF" stroke="#3B82F6" stroke-width="1.3"/>
      <text x="30" y="247" fill="#1D4ED8" font-size="13" font-weight="700">入口 ① 新建合同（送审）</text>
      <text x="30" y="267" fill="#334155" font-size="11">适用：尚未签章，须先走审批流程</text>
      <text x="30" y="285" fill="#1E40AF" font-size="11" font-weight="600">支持：表内 / 表外 / 对上</text>
      <text x="30" y="302" fill="#64748B" font-size="10">台账来源徽标：[新签送审]</text>

      <rect x="296" y="224" width="268" height="88" rx="8" fill="#FFFBEB" stroke="#F59E0B" stroke-width="1.3"/>
      <text x="310" y="247" fill="#B45309" font-size="13" font-weight="700">入口 ② 已签合同补录</text>
      <text x="310" y="267" fill="#334155" font-size="11">适用：线下已签，且无历史结/收付款</text>
      <text x="310" y="285" fill="#92400E" font-size="11" font-weight="600">支持：表外 / 对上 ｜ 分隔线 ｜ 业主主合同</text>
      <text x="310" y="302" fill="#64748B" font-size="10">表内不开放免审补录 · 徽标：[已签补录]</text>

      <rect x="576" y="224" width="268" height="88" rx="8" fill="#F1F5F9" stroke="#475569" stroke-width="1.3"/>
      <text x="590" y="247" fill="#0F172A" font-size="13" font-weight="700">入口 ③ 历史合同接管</text>
      <text x="590" y="267" fill="#334155" font-size="11">适用：老项目已签，已有历史结/收付款</text>
      <text x="590" y="285" fill="#334155" font-size="11" font-weight="600">支持：表内 / 表外 / 对上（财务核期初）</text>
      <text x="590" y="302" fill="#64748B" font-size="10">老项目已签表内合同统一走此口 · [历史接管]</text>
    </svg>
  </figure>`,

  table_in_flow: `
  <figure class="diagram-card">
    <div class="diagram-card__head">
      <span class="diagram-badge">流程图 2-1</span>
      <span class="diagram-title">表内新签（HT-）三步起草 → 6 节点并行审批 → 综合部用印 → 双签归档生效</span>
    </div>
    <svg viewBox="0 0 860 218" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif">
      <defs>
        <marker id="arrow2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#0052D9"/>
        </marker>
      </defs>
      <rect x="0" y="0" width="860" height="218" rx="10" fill="#F8FAFC"/>
      <!-- Stage 1: Draft -->
      <rect x="14" y="22" width="150" height="174" rx="8" fill="#FFFFFF" stroke="#3B82F6" stroke-width="1.4"/>
      <rect x="14" y="22" width="150" height="28" rx="8" fill="#EFF6FF"/>
      <text x="89" y="40" text-anchor="middle" fill="#1D4ED8" font-size="11.5" font-weight="700">① 合同员三步起草</text>
      <text x="26" y="72" fill="#0F172A" font-size="11" font-weight="600">Step 1 填核心与清单</text>
      <text x="26" y="88" fill="#64748B" font-size="10">存草稿即分 HT- 编号</text>
      <text x="26" y="114" fill="#0F172A" font-size="11" font-weight="600">Step 2 一键生成正文</text>
      <text x="26" y="130" fill="#64748B" font-size="10">下载 PDF 给乙方先盖章</text>
      <text x="26" y="156" fill="#0F172A" font-size="11" font-weight="600">Step 3 传乙方盖章件</text>
      <text x="26" y="172" fill="#64748B" font-size="10">3 项变绿 → 发起审批</text>

      <line x1="164" y1="109" x2="188" y2="109" stroke="#0052D9" stroke-width="2" marker-end="url(#arrow2)"/>

      <!-- Stage 2: 6-node parallel approval -->
      <rect x="192" y="16" width="286" height="186" rx="8" fill="#FFFFFF" stroke="#0052D9" stroke-width="1.6"/>
      <rect x="192" y="16" width="286" height="28" rx="8" fill="#0052D9"/>
      <text x="335" y="34" text-anchor="middle" fill="#FFFFFF" font-size="11.5" font-weight="700">② 6 职责并行审批（各职能同时审）</text>

      <rect x="204" y="54" width="124" height="36" rx="6" fill="#F1F5F9" stroke="#CBD5E1"/>
      <text x="266" y="69" text-anchor="middle" fill="#0F172A" font-size="10.5" font-weight="700">首节点按类型分流</text>
      <text x="266" y="83" text-anchor="middle" fill="#475569" font-size="9.5">物资 / 项目总工 / 综合部</text>

      <rect x="338" y="54" width="128" height="36" rx="6" fill="#DBEAFE" stroke="#2563EB" stroke-width="1.5"/>
      <text x="402" y="69" text-anchor="middle" fill="#1E40AF" font-size="11" font-weight="700">★ 合同部主管</text>
      <text x="402" y="83" text-anchor="middle" fill="#1D4ED8" font-size="9.5">核条款/主体/单价/上限</text>

      <rect x="204" y="100" width="82" height="32" rx="6" fill="#F8FAFC" stroke="#CBD5E1"/>
      <text x="245" y="120" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600">项目经理</text>

      <rect x="294" y="100" width="82" height="32" rx="6" fill="#F8FAFC" stroke="#CBD5E1"/>
      <text x="335" y="120" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600">财务主管</text>

      <rect x="384" y="100" width="82" height="32" rx="6" fill="#F8FAFC" stroke="#CBD5E1"/>
      <text x="425" y="120" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600">副总经理</text>

      <rect x="204" y="144" width="262" height="44" rx="6" fill="#FEF3C7" stroke="#F59E0B"/>
      <text x="335" y="163" text-anchor="middle" fill="#92400E" font-size="11.5" font-weight="700">终审：董事长 / 总经理（二选一或签）</text>
      <text x="335" y="179" text-anchor="middle" fill="#B45309" font-size="9.5">缺业主主合同或超额须勾选风险确认</text>

      <line x1="478" y1="109" x2="502" y2="109" stroke="#0052D9" stroke-width="2" marker-end="url(#arrow2)"/>

      <!-- Stage 3: Seal -->
      <rect x="506" y="40" width="124" height="138" rx="8" fill="#FFFFFF" stroke="#7C3AED" stroke-width="1.4"/>
      <rect x="506" y="40" width="124" height="28" rx="8" fill="#F3E8FF"/>
      <text x="568" y="58" text-anchor="middle" fill="#6D28D9" font-size="11.5" font-weight="700">③ 综合部用印</text>
      <text x="568" y="92" text-anchor="middle" fill="#0F172A" font-size="11" font-weight="600">自动派发用印</text>
      <text x="568" y="110" text-anchor="middle" fill="#64748B" font-size="10">免二次用印审批</text>
      <text x="568" y="136" text-anchor="middle" fill="#6D28D9" font-size="10.5" font-weight="600">点「确认已盖章」</text>
      <text x="568" y="156" text-anchor="middle" fill="#64748B" font-size="9.5">状态 → 待归档</text>

      <line x1="630" y1="109" x2="654" y2="109" stroke="#0052D9" stroke-width="2" marker-end="url(#arrow2)"/>

      <!-- Stage 4: Dual Archive & Effective -->
      <rect x="658" y="22" width="188" height="174" rx="8" fill="#ECFDF5" stroke="#059669" stroke-width="1.6"/>
      <rect x="658" y="22" width="188" height="28" rx="8" fill="#059669"/>
      <text x="752" y="40" text-anchor="middle" fill="#FFFFFF" font-size="11.5" font-weight="700">④ 双签归档生效</text>
      <text x="670" y="72" fill="#0F172A" font-size="11" font-weight="600">1. 专员传双方盖章 PDF</text>
      <text x="670" y="88" fill="#DC2626" font-size="9.5">严禁复用草稿或单方盖章件</text>
      <text x="670" y="114" fill="#0F172A" font-size="11" font-weight="600">2. 主管点「确认归档并生效」</text>
      <text x="670" y="130" fill="#475569" font-size="9.5">清晰度/签章有误可退回补正</text>
      <rect x="670" y="146" width="164" height="38" rx="6" fill="#FFFFFF" stroke="#10B981"/>
      <text x="752" y="163" text-anchor="middle" fill="#047857" font-size="10.5" font-weight="700">✓ 合同正式生效入台账</text>
      <text x="752" y="177" text-anchor="middle" fill="#059669" font-size="9.5">自动建档合作单位 · 可办结算</text>
    </svg>
  </figure>`,

  outside_vs_upward_fork: `
  <figure class="diagram-card">
    <div class="diagram-card__head">
      <span class="diagram-badge">对比图 3-1</span>
      <span class="diagram-title">表外新签（BW-，4 步免我方用印）vs 对上新签（DS-，5 步须综合部用印）关键分叉</span>
    </div>
    <svg viewBox="0 0 860 198" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif">
      <defs>
        <marker id="arr-o" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#D97706"/>
        </marker>
        <marker id="arr-p" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#7C3AED"/>
        </marker>
      </defs>
      <rect x="0" y="0" width="860" height="198" rx="10" fill="#F8FAFC"/>
      <!-- Row 1: Outside (BW-) -->
      <rect x="16" y="18" width="104" height="68" rx="8" fill="#FEF3C7" stroke="#D97706" stroke-width="1.4"/>
      <text x="68" y="45" text-anchor="middle" fill="#B45309" font-size="12" font-weight="700">表外合同 BW-</text>
      <text x="68" y="65" text-anchor="middle" fill="#92400E" font-size="10">施工企业 ↔ 下游</text>
      <line x1="120" y1="52" x2="144" y2="52" stroke="#D97706" stroke-width="1.8" marker-end="url(#arr-o)"/>

      <rect x="148" y="24" width="128" height="56" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="212" y="48" text-anchor="middle" fill="#0F172A" font-size="11" font-weight="600">1. 起草传草稿</text>
      <text x="212" y="66" text-anchor="middle" fill="#64748B" font-size="9.5">甲方施工企业自动锁</text>
      <line x1="276" y1="52" x2="300" y2="52" stroke="#D97706" stroke-width="1.8" marker-end="url(#arr-o)"/>

      <rect x="304" y="24" width="144" height="56" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="376" y="48" text-anchor="middle" fill="#0F172A" font-size="11" font-weight="600">2. 6 节点串行审批</text>
      <text x="376" y="66" text-anchor="middle" fill="#B45309" font-size="9.5">终审校验业主主合同超额</text>
      <line x1="448" y1="52" x2="474" y2="52" stroke="#D97706" stroke-width="1.8" stroke-dasharray="4 3"/>

      <rect x="476" y="24" width="124" height="56" rx="6" fill="#F1F5F9" stroke="#94A3B8" stroke-dasharray="4 3"/>
      <text x="538" y="48" text-anchor="middle" fill="#059669" font-size="11" font-weight="700">✓ 免我方用印</text>
      <text x="538" y="66" text-anchor="middle" fill="#64748B" font-size="9.5">自动跳过 · 施工企业盖章</text>
      <line x1="600" y1="52" x2="626" y2="52" stroke="#D97706" stroke-width="1.8" marker-end="url(#arr-o)"/>

      <rect x="630" y="24" width="214" height="56" rx="6" fill="#ECFDF5" stroke="#059669" stroke-width="1.4"/>
      <text x="737" y="46" text-anchor="middle" fill="#047857" font-size="11" font-weight="700">3~4. 双签归档 → 生效入账</text>
      <text x="737" y="65" text-anchor="middle" fill="#059669" font-size="9.5">自动入合作单位档案 · 可发付款需求</text>

      <!-- Row 2: Upward (DS-) -->
      <rect x="16" y="110" width="104" height="68" rx="8" fill="#F3E8FF" stroke="#7C3AED" stroke-width="1.4"/>
      <text x="68" y="137" text-anchor="middle" fill="#6D28D9" font-size="12" font-weight="700">对上合同 DS-</text>
      <text x="68" y="157" text-anchor="middle" fill="#5B21B6" font-size="10">施工企业 ↔ 我方</text>
      <line x1="120" y1="144" x2="144" y2="144" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#arr-p)"/>

      <rect x="148" y="116" width="128" height="56" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="212" y="140" text-anchor="middle" fill="#0F172A" font-size="11" font-weight="600">1. 起草传草稿</text>
      <text x="212" y="158" text-anchor="middle" fill="#64748B" font-size="9.5">乙方选我方参与公司</text>
      <line x1="276" y1="144" x2="300" y2="144" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#arr-p)"/>

      <rect x="304" y="116" width="144" height="56" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="376" y="140" text-anchor="middle" fill="#0F172A" font-size="11" font-weight="600">2. 6 节点串行审批</text>
      <text x="376" y="158" text-anchor="middle" fill="#64748B" font-size="9.5">不占下游超额预警额度</text>
      <line x1="448" y1="144" x2="472" y2="144" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#arr-p)"/>

      <rect x="476" y="116" width="124" height="56" rx="6" fill="#EDE9FE" stroke="#7C3AED" stroke-width="1.6"/>
      <text x="538" y="140" text-anchor="middle" fill="#5B21B6" font-size="11" font-weight="700">3. 综合部用印</text>
      <text x="538" y="158" text-anchor="middle" fill="#6D28D9" font-size="9.5">输密码确认我方已盖章</text>
      <line x1="600" y1="144" x2="626" y2="144" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#arr-p)"/>

      <rect x="630" y="116" width="214" height="56" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.4"/>
      <text x="737" y="138" text-anchor="middle" fill="#991B1B" font-size="11" font-weight="700">4~5. 主管密码确认 → 对上小计</text>
      <text x="737" y="157" text-anchor="middle" fill="#DC2626" font-size="9.5">不入下游成本/档案 · ✕ 禁对外付款</text>
    </svg>
  </figure>`,

  payment_six_nodes: `
  <figure class="diagram-card">
    <div class="diagram-card__head">
      <span class="diagram-badge">流程图 8-1</span>
      <span class="diagram-title">付款 6 节点串行审批链（合同部主管稳居第 4 节点）与资金出款红线</span>
    </div>
    <svg viewBox="0 0 860 202" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif">
      <defs>
        <marker id="arr-pay" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#0052D9"/>
        </marker>
      </defs>
      <rect x="0" y="0" width="860" height="202" rx="10" fill="#F8FAFC"/>
      <!-- 6 Serial Nodes -->
      <rect x="14" y="18" width="122" height="72" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="75" y="40" text-anchor="middle" fill="#64748B" font-size="10" font-weight="700">第 1 节点</text>
      <text x="75" y="60" text-anchor="middle" fill="#0F172A" font-size="11.5" font-weight="700">物资 / 综合部</text>
      <text x="75" y="78" text-anchor="middle" fill="#64748B" font-size="9.5">按合同类型分流</text>
      <line x1="136" y1="54" x2="152" y2="54" stroke="#0052D9" stroke-width="1.6" marker-end="url(#arr-pay)"/>

      <rect x="156" y="18" width="110" height="72" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="211" y="40" text-anchor="middle" fill="#64748B" font-size="10" font-weight="700">第 2 节点</text>
      <text x="211" y="60" text-anchor="middle" fill="#0F172A" font-size="11.5" font-weight="700">项目经理</text>
      <text x="211" y="78" text-anchor="middle" fill="#64748B" font-size="9.5">现场履约确认</text>
      <line x1="266" y1="54" x2="282" y2="54" stroke="#0052D9" stroke-width="1.6" marker-end="url(#arr-pay)"/>

      <rect x="286" y="18" width="110" height="72" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="341" y="40" text-anchor="middle" fill="#64748B" font-size="10" font-weight="700">第 3 节点</text>
      <text x="341" y="60" text-anchor="middle" fill="#0F172A" font-size="11.5" font-weight="700">财务主管</text>
      <text x="341" y="78" text-anchor="middle" fill="#64748B" font-size="9.5">账目与票据核对</text>
      <line x1="396" y1="54" x2="412" y2="54" stroke="#0052D9" stroke-width="1.6" marker-end="url(#arr-pay)"/>

      <rect x="416" y="12" width="144" height="84" rx="8" fill="#0052D9" stroke="#1E40AF" stroke-width="2"/>
      <text x="488" y="34" text-anchor="middle" fill="#BFDBFE" font-size="10" font-weight="700">★ 第 4 节点（核心把关）</text>
      <text x="488" y="56" text-anchor="middle" fill="#FFFFFF" font-size="13" font-weight="700">合同部主管</text>
      <text x="488" y="76" text-anchor="middle" fill="#DBEAFE" font-size="9.5">核合同/结算/账号/出款边界</text>
      <line x1="560" y1="54" x2="576" y2="54" stroke="#0052D9" stroke-width="1.6" marker-end="url(#arr-pay)"/>

      <rect x="580" y="18" width="104" height="72" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
      <text x="632" y="40" text-anchor="middle" fill="#64748B" font-size="10" font-weight="700">第 5 节点</text>
      <text x="632" y="60" text-anchor="middle" fill="#0F172A" font-size="11.5" font-weight="700">副总经理</text>
      <text x="632" y="78" text-anchor="middle" fill="#64748B" font-size="9.5">经营复核</text>
      <line x1="684" y1="54" x2="700" y2="54" stroke="#0052D9" stroke-width="1.6" marker-end="url(#arr-pay)"/>

      <rect x="704" y="18" width="142" height="72" rx="8" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.5"/>
      <text x="775" y="40" text-anchor="middle" fill="#B45309" font-size="10" font-weight="700">第 6 节点（终审或签）</text>
      <text x="775" y="60" text-anchor="middle" fill="#92400E" font-size="11.5" font-weight="700">董事长 / 总经理</text>
      <text x="775" y="78" text-anchor="middle" fill="#B45309" font-size="9.5">批过仅进「已批待付」</text>

      <!-- Bottom Guardrails -->
      <rect x="14" y="114" width="268" height="74" rx="8" fill="#EFF6FF" stroke="#3B82F6"/>
      <text x="28" y="136" fill="#1D4ED8" font-size="11.5" font-weight="700">表内合同（HT-）→ 我方出纳实付</text>
      <text x="28" y="155" fill="#334155" font-size="10">• 预付超 30% 弹红框软预警提醒审批人</text>
      <text x="28" y="172" fill="#334155" font-size="10">• 无固定总价未设上限则硬拦截禁预付</text>

      <rect x="296" y="114" width="276" height="74" rx="8" fill="#FFFBEB" stroke="#D97706"/>
      <text x="310" y="136" fill="#B45309" font-size="11.5" font-weight="700">表外合同（BW-）→ 双重拦我方出纳</text>
      <text x="310" y="155" fill="#334155" font-size="10">• 仅走「施工企业付款需求审批单」</text>
      <text x="310" y="172" fill="#334155" font-size="10">• 批后不进出纳队列，由财务记施工企业实付</text>

      <rect x="586" y="114" width="260" height="74" rx="8" fill="#FEF2F2" stroke="#DC2626"/>
      <text x="600" y="136" fill="#B91C1C" font-size="11.5" font-weight="700">对上合同（DS-）→ 严禁对外付款</text>
      <text x="600" y="155" fill="#334155" font-size="10">• 属施工企业向我方付款的内部往来</text>
      <text x="600" y="172" fill="#334155" font-size="10">• 系统无付款入口，后端强拦截任何对外请款</text>
    </svg>
  </figure>`
};

// Map section heading prefixes -> screenshots & SVG diagrams to weave right underneath!
const SECTION_ATTACHMENTS = {
  "### 1.2 左侧「合同岗」5 项菜单地图": [
    { type: "img", key: "ch01_sidebar_and_workbench", fig: "图 1-1", caption: "合同工作台全景（合同员视角）：左侧「合同岗」5 项入口、顶部三大对称按钮与四类隔离小计卡" },
    { type: "img", key: "ch01_top_three_dropdowns", fig: "图 1-2", caption: "顶部「已签合同补录」下拉分隔线：用签字双方把「表外 / 对上」与「业主主合同」彻底区隔" }
  ],
  "### 1.2.1 合同部主管每日待办寻路图": [
    { type: "img", key: "ch01_director_daily_inbox", fig: "图 1-3", caption: "合同部主管每日待办入口一：「审批中心 → 待我审批」集中处理合同审批与付款第 4 节点审批" },
    { type: "img", key: "ch01_director_home_todo", fig: "图 1-4", caption: "合同部主管每日待办入口二：「首页 → 待我处理」额外汇总双签归档确认与历史接管复核" }
  ],
  "### 1.3 四类合同与三大入口：一张表彻底分清": [
    { type: "svg", key: "four_contracts_map" }
  ],
  "### 1.5 合作单位档案：只读与自动建档机制": [
    { type: "img", key: "ch01_business_parties", fig: "图 1-5", caption: "「合作单位档案」合同部只读视角：下游合同生效后系统自动建档并按业务类型打标签，无手工新建按钮" }
  ],
  "### 2.1 进入路径与三步在线起草": [
    { type: "img", key: "ch02_step1_basic_and_amount", fig: "图 2-1", caption: "表内新签步骤 1：切换「无固定总价」模式后自动隐藏总额，并可设置「预付款固定上限」" },
    { type: "img", key: "ch02_step2_body_editor", fig: "图 2-2", caption: "表内新签步骤 2：一键套用模板生成规范合同正文并下载 PDF 交乙方盖章" },
    { type: "img", key: "ch02_step3_submit_approval", fig: "图 2-3", caption: "表内新签步骤 3：敞口合同送审提示、三项检查全部变绿后点击「发起合同审批」" }
  ],
  "### 2.2 6 节点并行审批流": [
    { type: "svg", key: "table_in_flow" },
    { type: "img", key: "ch02_approval_chain_detail", fig: "图 2-4", caption: "无固定总价表内合同（HT-2026-002）审批中详情：明确显示「无固定总价」与预付款上限 ¥80,000" }
  ],
  "### 2.3 综合部线下用印与双签原件归档": [
    { type: "img", key: "ch02_seal_and_archive_confirm", fig: "图 2-5", caption: "表内合同双签归档复核：综合部已盖章、专员已上传双签原件，合同部主管核对后点「确认归档并生效」" }
  ],
  "### 3.1 起草与提交审批": [
    { type: "img", key: "ch03_external_upward_create", fig: "图 3-1", caption: "表外 / 对上新签送审页：选定项目后「甲方（施工企业）」自动锁定，支持固定总价与无固定总价" }
  ],
  "### 3.2 审批链与关键分叉：表外免我方用印 vs 对上须综合部用印": [
    { type: "svg", key: "outside_vs_upward_fork" },
    { type: "img", key: "ch03_outside_detail", fig: "图 3-2", caption: "表外新签 BW-2026-001 详情：顶部 4 步进度条自动跳过我方用印，已归档生效并支持下载审批单 PDF" }
  ],
  "### 3.3 双签原件归档与主管密码一步自认": [
    { type: "img", key: "ch03_upward_detail_and_self_confirm", fig: "图 3-3", caption: "对上新签 DS-2026-001 归档区：综合部已用印，合同部主管可勾选密码一步自认立即归档生效" }
  ],
  "### 4.1 页签 1：表外合同补录": [
    { type: "img", key: "ch04_signed_record_page_overview", fig: "图 4-1", caption: "独立「已签合同补录」专页（页签 1）：顶部三类边界声明醒目防混，合同员无需进入项目工作台即可办理" }
  ],
  "### 4.3 页签 3：业主主合同登记与补充协议": [
    { type: "img", key: "ch04_owner_contract_and_supplement", fig: "图 4-2", caption: "业主主合同登记与补充协议（页签 3）：YZ-2026-001（¥1,850 万）加增项补充协议 +¥120 万，实时更新有效总包额 ¥1,970 万" }
  ],
  "### 5.1 两种变更通道怎么选？": [
    { type: "img", key: "ch05_change_vs_signed_supplement", fig: "图 5-1", caption: "表内已生效合同（HT-2026-001）变更与完工区：「起草变更或补充协议」「补充/变更」与「税务资料」清晰并列" }
  ],
  "### 5.4 合同模板库": [
    { type: "img", key: "ch05_template_studio", fig: "图 5-2", caption: "合同部主管专属「合同模板库」：在线维护 6 类标准合同开头、标准条款并实时预览样稿 A4 PDF" }
  ],
  "### 6.1 第 1 步": [
    { type: "img", key: "ch06_takeover_list", fig: "图 6-1", caption: "历史合同接管列表：表内合同（HT-2025-088）与对上合同（DS-TK-）全打通，按分类徽标一眼区分" },
    { type: "img", key: "ch06_takeover_step1_upward", fig: "图 6-2", caption: "对上历史合同接管步骤 1：支持固定总价与无固定总价切换，期初支持填写历史已结与历史已收金额" }
  ],
  "### 6.2 第 2 步": [
    { type: "img", key: "ch06_takeover_step2_finance_director", fig: "图 6-3", caption: "历史合同接管步骤 2：财务已核对期初金额（历史已结 ¥20 万 / 历史已收 ¥15 万），合同部主管核验后点「复核通过并归档」" }
  ],
  "### 7.2 登记与主管复核入账流程": [
    { type: "img", key: "ch07_signed_settlement_form", fig: "图 7-1", caption: "「已签结算登记」主入口：下拉仅列出已生效合同（表内/表外前缀清晰），右侧实时累计与结算单状态列表" },
    { type: "img", key: "ch07_settlement_ledger", fig: "图 7-2", caption: "独立台账「结算台账」：汇集全部已复核入账结算单，支持检索、查看原单与一键导出当前筛选" }
  ],
  "### 8.1 全口径「合同台账」": [
    { type: "img", key: "ch08_full_contract_ledger", fig: "图 8-1", caption: "全口径「已入账合同总台账」：4 张物理隔离小计卡、另含 1 份无固定总价提示、多维筛选与全口径导出" }
  ],
  "### 8.2 三类合同如何正确衔接付款": [
    { type: "svg", key: "payment_six_nodes" },
    { type: "img", key: "ch08_payment_handoff_and_caps", fig: "图 8-2", caption: "表外合同「施工企业付款需求审批单」：醒目拦截横幅阻断我方出纳出款，并自动核算累计已确认结算与可申余额" },
    { type: "img", key: "ch08_director_payment_review", fig: "图 8-3", caption: "付款 6 节点串行审批进度图（FK-2026-001）：前 3 节点已通过，当前停在第 4 节点等待「合同部主管」把关" }
  ],
  "### 8.3 审批单 PDF 与电子归档 ZIP 一键下载": [
    { type: "img", key: "ch05_effective_contract_header_zip", fig: "图 8-4", caption: "表内生效合同顶部快捷栏：免密码一键「下载合同审批单 PDF」与「一键打包电子归档 (ZIP)」" }
  ]
};

function loadImageDataUri(key) {
  const imgPath = path.join(capturesDir, `${key}.png`);
  if (!fs.existsSync(imgPath)) {
    throw new Error(`缺少必需的真实界面截图：${imgPath}`);
  }
  const b64 = fs.readFileSync(imgPath).toString("base64");
  return `data:image/png;base64,${b64}`;
}

function renderAttachment(item) {
  if (item.type === "svg") {
    return SVG_DIAGRAMS[item.key] || "";
  }
  const src = loadImageDataUri(item.key);
  return `
  <figure class="shot-card">
    <div class="shot-frame">
      <div class="shot-chrome">
        <span class="dot dot--r"></span><span class="dot dot--y"></span><span class="dot dot--g"></span>
        <span class="shot-chrome__title">建工智管 · 脱敏示范工程真实界面</span>
      </div>
      <img src="${src}" alt="${escapeHtml(item.caption)}" />
    </div>
    <figcaption><span class="fig-num">${escapeHtml(item.fig)}</span>${escapeHtml(item.caption)}</figcaption>
  </figure>`;
}

function getSectionAttachments(h3Line) {
  for (const [prefix, items] of Object.entries(SECTION_ATTACHMENTS)) {
    if (h3Line.startsWith(prefix)) return items;
  }
  return [];
}

function parseMarkdownSections(mdText) {
  const lines = mdText.split(/\r?\n/);
  const sections = [];
  let current = null;

  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (current) sections.push(current);
      current = { heading: line.slice(3).trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);
  return sections;
}

function renderMarkdownBody(lines, { attachScreenshots = true } = {}) {
  const blocks = [];
  let i = 0;
  let pendingH3Attachments = [];

  function flushPendingAttachments() {
    if (pendingH3Attachments.length > 0) {
      for (const att of pendingH3Attachments) {
        blocks.push(renderAttachment(att));
      }
      pendingH3Attachments = [];
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed || trimmed === "---") {
      i += 1;
      continue;
    }

    // H3 heading -> flush previous H3's screenshots BEFORE starting new H3!
    if (trimmed.startsWith("### ")) {
      flushPendingAttachments();
      const title = trimmed.slice(4).trim();
      blocks.push(`<h3>${formatInline(title)}</h3>`);
      if (attachScreenshots) {
        pendingH3Attachments = getSectionAttachments(trimmed);
      }
      i += 1;
      continue;
    }

    // H4 heading
    if (trimmed.startsWith("#### ")) {
      const title = trimmed.slice(5).trim();
      blocks.push(`<h4>${formatInline(title)}</h4>`);
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(`<pre class="code-flow"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const joined = qLines.join("\n");
      const isWarning = /铁律|红线|避坑|隔离|严禁|禁止|关键规矩/.test(joined);
      const isCase = /示范案例|适用前提/.test(joined);
      const cls = isCase ? "callout callout--case" : isWarning ? "callout callout--warn" : "callout callout--info";
      const htmlLines = qLines.map((l) => `<p>${formatInline(l.replace(/  $/, ""))}</p>`).join("");
      blocks.push(`<div class="${cls}">${htmlLines}</div>`);
      continue;
    }

    // Markdown Table
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      const headerCells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
      const alignCells = lines[i + 1].trim().slice(1, -1).split("|").map((c) => {
        const s = c.trim();
        if (s.startsWith(":") && s.endsWith(":")) return "center";
        if (s.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
        bodyRows.push(cells);
        i += 1;
      }
      const thead = `<thead><tr>${headerCells
        .map((c, idx) => `<th style="text-align:${alignCells[idx] || "left"}">${formatInline(c)}</th>`)
        .join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map(
          (row) =>
            `<tr>${row
              .map((c, idx) => `<td style="text-align:${alignCells[idx] || "left"}">${formatInline(c)}</td>`)
              .join("")}</tr>`
        )
        .join("")}</tbody>`;
      blocks.push(`<table class="doc-table">${thead}${tbody}</table>`);
      continue;
    }

    // Ordered or Unordered list (including nested sub-bullets!)
    if (/^(\d+\.\s+|- )/.test(trimmed)) {
      const isOrdered = /^\d+\.\s+/.test(trimmed);
      const tag = isOrdered ? "ol" : "ul";
      const listItems = [];
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (!curTrim) break;
        const isTopItem = isOrdered ? /^\d+\.\s+/.test(curTrim) && !cur.startsWith("   ") : curTrim.startsWith("- ") && !cur.startsWith("  ");
        const isSubItem = /^\s{2,}-\s+/.test(cur);
        if (isTopItem) {
          const content = isOrdered ? curTrim.replace(/^\d+\.\s+/, "") : curTrim.slice(2);
          listItems.push({ main: content, subs: [] });
          i += 1;
        } else if (isSubItem && listItems.length > 0) {
          listItems[listItems.length - 1].subs.push(curTrim.slice(2));
          i += 1;
        } else {
          break;
        }
      }
      const itemsHtml = listItems
        .map((it) => {
          const subHtml = it.subs.length
            ? `<ul class="sub-list">${it.subs.map((s) => `<li>${formatInline(s)}</li>`).join("")}</ul>`
            : "";
          return `<li>${formatInline(it.main)}${subHtml}</li>`;
        })
        .join("");
      blocks.push(`<${tag} class="doc-list">${itemsHtml}</${tag}>`);
      continue;
    }

    // Normal paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("#") &&
      !lines[i].trim().startsWith(">") &&
      !lines[i].trim().startsWith("|") &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith("---") &&
      !/^(\d+\.\s+|- )/.test(lines[i].trim())
    ) {
      pLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(`<p class="body-p">${formatInline(pLines.join(" "))}</p>`);
  }

  flushPendingAttachments();
  return blocks.join("\n");
}

function buildSectionBanner(section, index) {
  const h = section.heading;
  let badge = "OVERVIEW";
  let title = h;
  let accent = "#0052D9";
  let id = `sec-${index}`;

  const chMatch = h.match(/^第\s*(\d+)\s*章\s*·\s*(.+)$/);
  if (chMatch) {
    const num = chMatch[1].padStart(2, "0");
    badge = `CHAPTER ${num}`;
    title = chMatch[2];
    id = `ch${num}`;
  } else if (h.startsWith("附录 A")) {
    badge = "APPENDIX A";
    title = h.replace(/^附录 A\s*·\s*/, "");
    accent = "#DC2626";
    id = "appendix-a";
  } else if (h.startsWith("附录 B")) {
    badge = "APPENDIX B · DESK CARD";
    title = h.replace(/^附录 B\s*·\s*/, "");
    accent = "#059669";
    id = "appendix-b";
  }

  const cleanTitle = title.replace(/`/g, "");
  return { badge, title: cleanTitle, accent, id };
}

function renderCheatSheetPage() {
  return `
  <section class="chapter-section page-break cheat-page" id="appendix-b">
    <div class="cheat-header">
      <div>
        <div class="cheat-header__badge">APPENDIX B · 建议单页打印贴工位</div>
        <h2>合同部实战一页速查卡</h2>
      </div>
      <div class="cheat-header__meta">建工智管 · 合同部专用<br/>2026.12 统一工作台版</div>
    </div>

    <div class="cheat-grid">
      <div class="cheat-box cheat-box--blue">
        <h3>① 三大顶部入口口诀（一眼不点错）</h3>
        <ul>
          <li><strong>还没签章、须先审批</strong> → 点 <code>新建合同（送审）</code>（表内 / 表外 / 对上，徽标 <strong>新签送审</strong>）</li>
          <li><strong>线下已签、无历史结/收付款</strong> → 点 <code>已签合同补录</code>（表外 / 对上 / 分隔线下 业主主合同，徽标 <strong>已签补录</strong>）</li>
          <li><strong>老项目已签、已有历史结/收付款</strong> → 点 <code>历史合同接管</code>（表内 / 表外 / 对上全打通，先财务核期初，徽标 <strong>历史接管</strong>）</li>
          <li><strong>表内合同铁律</strong>：绝不开放免审直录！老项目已签表内合同（哪怕期初为 0）一律走 <code>历史合同接管</code>。</li>
        </ul>
      </div>

      <div class="cheat-box cheat-box--amber">
        <h3>② 四类合同主体与红线口诀</h3>
        <ul>
          <li><strong>表内合同（HT-）</strong>：我方 ↔ 下游｜计下游成本｜须我方用印｜自动建下游档案｜正常走我方出纳付款</li>
          <li><strong>表外合同（BW-）</strong>：施工企业 ↔ 下游｜计下游成本｜<strong>免我方用印</strong>｜自动建下游档案｜<strong>拦我方出纳，走付款需求单</strong></li>
          <li><strong>对上合同（DS-）</strong>：施工企业 ↔ 我方｜内部往来单独小计｜须我方用印｜不入下游成本与档案｜<strong>严禁对外付款</strong></li>
          <li><strong>业主主合同（纸面号）</strong>：业主 ↔ 施工企业｜仅作有效总包额与超额预警基准｜<strong>绝不属于对上合同！</strong></li>
        </ul>
      </div>

      <div class="cheat-box cheat-box--navy">
        <h3>③ 合同部主管每日待办寻路图</h3>
        <ul>
          <li><strong>审批中心 → 待我审批</strong>：表内/表外/对上新签审批、正式变更审批、<strong>付款第 4 节点</strong>、待补合同暂付款、履约三职责确认、对上金额修订</li>
          <li><strong>首页 → 待我处理</strong>：涵盖全部审批，<strong>额外汇总：表内双签归档确认、历史合同接管复核</strong></li>
          <li><strong>短信提醒直达专页</strong>（不进审批中心）：<code>已签结算登记</code>（复核入账）、<code>已签合同补录</code>（确认生效）、具体合同详情（已签补充协议复核）</li>
        </ul>
      </div>

      <div class="cheat-box cheat-box--emerald">
        <h3>④ 无固定总价、撤回与急付补救</h3>
        <ul>
          <li><strong>无固定总价</strong>：全入口支持切换，不填总额、<strong>不计作 ¥0.00</strong>；默认禁预付，合同有明确上限才可填「预付款固定上限」</li>
          <li><strong>填错怎么撤</strong>：新签审批中可点 <code>撤回</code>；历史接管推财务、已签结算交主管后<strong>不可撤回</strong>，请财务/主管退回驳回后重改</li>
          <li><strong>合同没签完急着付钱</strong>：严禁录假合同！走 <code>财务岗 → 待补合同暂付款</code>，待表内合同生效后由主管一键绑定核销转预付</li>
        </ul>
      </div>
    </div>

    <div class="cheat-flow-strip">
      <div class="cheat-flow-strip__title">⑤ 全链路生效与资金闭环（严禁跳步）</div>
      <div class="cheat-steps">
        <span>1. 起草送审</span><em>→</em>
        <span>2. 6 节点审批</span><em>→</em>
        <span>3. 综合部用印<small>(表外免)</small></span><em>→</em>
        <span>4. 传双签原件</span><em>→</em>
        <span>5. 主管确认生效</span><em>→</em>
        <span>6. 已签结算复核</span><em>→</em>
        <span>7. 付款审第 4 节点</span><em>→</em>
        <span>8. 出纳实付传凭证</span>
      </div>
    </div>

    <table class="doc-table cheat-routes">
      <thead>
        <tr>
          <th>左侧菜单分组</th>
          <th>常用页面名称</th>
          <th>核心职责与分工</th>
        </tr>
      </thead>
      <tbody>
        <tr><td><strong>合同岗</strong></td><td>合同工作台 / 已签合同补录 / 历史合同接管 / 结算工作台 / 合同模板库</td><td>日常办单、三类补录、老合同接管、已签结算复核、主管维护模板</td></tr>
        <tr><td><strong>独立台账</strong></td><td>合同台账（四类隔离小计） / 结算台账 / 付款台账</td><td>正式生效总账查询、筛选导出 Excel、下载审批单 PDF 与电子归档 ZIP</td></tr>
        <tr><td><strong>财务岗 / 系统管理</strong></td><td>付款工作台 / 待补合同暂付款 / 合作单位档案（只读）</td><td>发起表内付款或表外付款需求、急付核销、查阅自动建档的下游单位</td></tr>
      </tbody>
    </table>
  </section>`;
}

function buildHtml(mdText) {
  const sections = parseMarkdownSections(mdText);
  const tocItems = [];
  const renderedSections = [];

  for (let idx = 0; idx < sections.length; idx += 1) {
    const sec = sections[idx];
    const meta = buildSectionBanner(sec, idx);

    if (sec.heading.startsWith("全书总览")) {
      // Handled specially on Page 2 together with TOC!
      continue;
    }

    tocItems.push({
      badge: meta.badge,
      title: meta.title,
      id: meta.id
    });

    if (sec.heading.startsWith("附录 B")) {
      renderedSections.push(renderCheatSheetPage());
      continue;
    }

    const bodyHtml = renderMarkdownBody(sec.lines, { attachScreenshots: true });
    renderedSections.push(`
      <section class="chapter-section page-break" id="${meta.id}">
        <header class="chapter-banner" style="border-left-color:${meta.accent}">
          <div class="chapter-banner__badge" style="color:${meta.accent}">${escapeHtml(meta.badge)}</div>
          <h2 class="chapter-banner__title">${escapeHtml(meta.title)}</h2>
        </header>
        <div class="chapter-body">
          ${bodyHtml}
        </div>
      </section>
    `);
  }

  const tocHtml = tocItems
    .map(
      (item) => `
      <a class="toc-item" href="#${item.id}">
        <span class="toc-item__badge">${escapeHtml(item.badge)}</span>
        <span class="toc-item__title">${escapeHtml(item.title)}</span>
      </a>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>建工智管 · 合同部实战操作指南</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 18mm 15mm 18mm 15mm;
    }
    @page :first {
      margin: 0;
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      color: #1E293B;
      font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 9.6pt;
      line-height: 1.62;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    /* ================= COVER PAGE ================= */
    .cover-page {
      position: relative;
      width: 210mm;
      height: 297mm;
      background: linear-gradient(155deg, #091B34 0%, #0F294A 52%, #163B6B 100%);
      color: #FFFFFF;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 24mm 20mm 18mm 20mm;
      page-break-after: always;
    }
    .cover-grid {
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px);
      background-size: 16mm 16mm;
      pointer-events: none;
    }
    .cover-accent-svg {
      position: absolute;
      right: -12mm;
      top: 18mm;
      width: 118mm;
      opacity: 0.16;
      pointer-events: none;
    }
    .cover-top {
      position: relative;
      z-index: 2;
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid rgba(255,255,255,0.18);
      padding-bottom: 14px;
    }
    .cover-brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .cover-logo {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      background: #0052D9;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 18px;
      color: #FFFFFF;
      box-shadow: 0 4px 12px rgba(0, 82, 217, 0.45);
    }
    .cover-brand-name {
      font-size: 15pt;
      font-weight: 700;
      letter-spacing: 1px;
    }
    .cover-brand-sub {
      font-size: 8.5pt;
      color: #93C5FD;
      letter-spacing: 0.5px;
    }
    .cover-edition {
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(59, 130, 246, 0.22);
      border: 1px solid rgba(147, 197, 253, 0.4);
      font-size: 8.5pt;
      font-weight: 600;
      color: #DBEAFE;
    }
    .cover-hero {
      position: relative;
      z-index: 2;
      margin-top: 26mm;
    }
    .cover-kicker {
      display: inline-block;
      padding: 4px 12px;
      background: #0052D9;
      border-radius: 4px;
      font-size: 9pt;
      font-weight: 700;
      letter-spacing: 1.5px;
      margin-bottom: 14px;
    }
    .cover-title {
      margin: 0;
      font-size: 34pt;
      font-weight: 800;
      line-height: 1.2;
      letter-spacing: 1px;
    }
    .cover-subtitle {
      margin: 14px 0 0;
      font-size: 13pt;
      color: #CBD5E1;
      font-weight: 400;
      line-height: 1.55;
      max-width: 148mm;
    }
    .cover-roles {
      margin-top: 24px;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }
    .cover-role-chip {
      padding: 7px 14px;
      border-radius: 6px;
      background: rgba(255,255,255,0.1);
      border: 1px solid rgba(255,255,255,0.2);
      font-size: 9.5pt;
      font-weight: 600;
      color: #F8FAFC;
    }
    .cover-metrics {
      position: relative;
      z-index: 2;
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-top: 26mm;
    }
    .cover-metric {
      background: rgba(255,255,255,0.07);
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 8px;
      padding: 12px 12px;
    }
    .cover-metric__num {
      font-size: 17pt;
      font-weight: 800;
      color: #60A5FA;
      line-height: 1.2;
    }
    .cover-metric__lbl {
      margin-top: 4px;
      font-size: 8.5pt;
      color: #CBD5E1;
    }
    .cover-footer {
      position: relative;
      z-index: 2;
      border-top: 1px solid rgba(255,255,255,0.18);
      padding-top: 14px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      font-size: 8.5pt;
      color: #94A3B8;
      line-height: 1.6;
    }

    .cover-page code {
      background: rgba(255, 255, 255, 0.14);
      color: #DBEAFE;
      border-color: rgba(147, 197, 253, 0.35);
    }

    /* ================= TOC + IRON RULES PAGE ================= */
    .toc-page {
      page-break-after: always;
    }
    .toc-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 2px solid #0F294A;
      padding-bottom: 8px;
      margin-bottom: 14px;
    }
    .toc-header h2 {
      margin: 0;
      font-size: 17pt;
      color: #0F294A;
      letter-spacing: 0.5px;
    }
    .toc-header span {
      font-size: 8.5pt;
      color: #64748B;
      font-weight: 600;
      letter-spacing: 1px;
    }
    .toc-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px 14px;
      margin-bottom: 18px;
    }
    .toc-item {
      display: flex;
      flex-direction: column;
      padding: 8px 11px;
      border-radius: 7px;
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      text-decoration: none;
      color: inherit;
    }
    .toc-item__badge {
      font-size: 7.5pt;
      font-weight: 700;
      color: #0052D9;
      letter-spacing: 0.8px;
    }
    .toc-item__title {
      font-size: 9.2pt;
      font-weight: 600;
      color: #0F172A;
      margin-top: 2px;
      line-height: 1.35;
    }

    .legend-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 7px;
      padding: 9px 12px;
      border-radius: 7px;
      background: #F1F5F9;
      border: 1px solid #E2E8F0;
      font-size: 8.5pt;
      color: #334155;
      margin-bottom: 18px;
    }

    .iron-title {
      margin: 0 0 10px;
      font-size: 13pt;
      color: #0F294A;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .iron-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .iron-card {
      padding: 11px 13px;
      border-radius: 8px;
      background: #FFFFFF;
      border: 1px solid #E2E8F0;
      border-left: 4px solid #0052D9;
    }
    .iron-card--2 { border-left-color: #059669; }
    .iron-card--3 { border-left-color: #DC2626; }
    .iron-card--4 { border-left-color: #D97706; }
    .iron-card__num {
      font-size: 8pt;
      font-weight: 800;
      color: #64748B;
      letter-spacing: 0.6px;
    }
    .iron-card h4 {
      margin: 2px 0 5px;
      font-size: 10pt;
      color: #0F172A;
    }
    .iron-card p {
      margin: 0;
      font-size: 8.6pt;
      color: #475569;
      line-height: 1.5;
    }
    .demo-disclaimer {
      margin-top: 14px;
      padding: 9px 12px;
      border-radius: 7px;
      background: #EFF6FF;
      border: 1px solid #BFDBFE;
      font-size: 8.4pt;
      color: #1E3A8A;
    }

    /* ================= CHAPTER LAYOUT ================= */
    .page-break {
      page-break-before: always;
    }
    .chapter-banner {
      padding: 11px 15px;
      background: linear-gradient(90deg, #F8FAFC 0%, #EFF6FF 100%);
      border: 1px solid #DBEAFE;
      border-left: 5px solid #0052D9;
      border-radius: 0 8px 8px 0;
      margin-bottom: 13px;
      break-after: avoid;
    }
    .chapter-banner__badge {
      font-size: 8pt;
      font-weight: 800;
      letter-spacing: 1.2px;
      margin-bottom: 2px;
    }
    .chapter-banner__title {
      margin: 0;
      font-size: 15.5pt;
      color: #0F294A;
      font-weight: 800;
      line-height: 1.28;
    }

    h3 {
      margin: 14px 0 7px;
      font-size: 11.5pt;
      color: #0F294A;
      font-weight: 700;
      padding-bottom: 4px;
      border-bottom: 1px solid #E2E8F0;
      break-after: avoid;
    }
    h4 {
      margin: 10px 0 5px;
      font-size: 10pt;
      color: #1E3A5F;
      font-weight: 700;
      break-after: avoid;
    }
    .body-p {
      margin: 0 0 7px;
      color: #334155;
    }
    code {
      font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
      font-size: 8.6pt;
      background: #F1F5F9;
      color: #0F294A;
      padding: 1px 4.5px;
      border-radius: 3.5px;
      border: 1px solid #E2E8F0;
    }

    /* Role pills */
    .role-pill {
      display: inline-block;
      vertical-align: middle;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 7.8pt;
      font-weight: 700;
      margin-left: 4px;
      line-height: 1.45;
    }
    .role-pill--staff { background: #DBEAFE; color: #1D4ED8; border: 1px solid #93C5FD; }
    .role-pill--director { background: #E0E7FF; color: #3730A3; border: 1px solid #A5B4FC; }
    .role-pill--collab { background: #CCFBF1; color: #0F766E; border: 1px solid #5EEAD4; }
    .role-pill--finance { background: #FEF3C7; color: #B45309; border: 1px solid #FCD34D; }
    .role-pill--seal { background: #F3E8FF; color: #6D28D9; border: 1px solid #D8B4FE; }
    .role-pill--all { background: #F1F5F9; color: #334155; border: 1px solid #CBD5E1; }

    /* Symbols */
    .sym {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      font-size: 8.5pt;
      font-weight: 800;
    }
    .sym--yes { background: #DCFCE7; color: #15803D; }
    .sym--no { background: #FEE2E2; color: #DC2626; }

    /* Callouts */
    .callout {
      margin: 8px 0 10px;
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 8.9pt;
      line-height: 1.55;
      break-inside: avoid;
    }
    .callout p { margin: 2px 0; }
    .callout--info { background: #EFF6FF; border-left: 3.5px solid #0052D9; color: #1E3A8A; }
    .callout--warn { background: #FFFBEB; border-left: 3.5px solid #D97706; color: #78350F; }
    .callout--case { background: #F0FDF4; border-left: 3.5px solid #059669; color: #065F46; }

    /* Lists */
    .doc-list {
      margin: 4px 0 9px;
      padding-left: 19px;
    }
    .doc-list li {
      margin-bottom: 4px;
      color: #334155;
    }
    .sub-list {
      margin: 3px 0 4px;
      padding-left: 16px;
      list-style-type: disc;
    }
    .sub-list li {
      margin-bottom: 2.5px;
      font-size: 9pt;
      color: #475569;
    }

    /* Code flow box */
    .code-flow {
      margin: 8px 0 10px;
      padding: 9px 12px;
      background: #0F172A;
      color: #E2E8F0;
      border-radius: 7px;
      font-size: 7.5pt;
      line-height: 1.55;
      overflow-x: hidden;
      white-space: pre-wrap;
      break-inside: avoid;
    }
    .code-flow code {
      background: transparent;
      color: inherit;
      border: none;
      padding: 0;
      font-size: inherit;
    }

    /* Tables */
    .doc-table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 11px;
      font-size: 8.5pt;
      line-height: 1.48;
      background: #FFFFFF;
    }
    .doc-table thead {
      display: table-header-group;
    }
    .doc-table tr {
      break-inside: avoid;
    }
    .doc-table th {
      background: #0F294A;
      color: #FFFFFF;
      font-weight: 600;
      padding: 6.5px 8px;
      border: 1px solid #0F294A;
    }
    .doc-table th code {
      background: rgba(255, 255, 255, 0.16);
      color: #E0F2FE;
      border-color: rgba(255, 255, 255, 0.28);
    }
    .doc-table td {
      padding: 6px 8px;
      border: 1px solid #CBD5E1;
      vertical-align: top;
      color: #334155;
    }
    .doc-table tbody tr:nth-child(even) td {
      background: #F8FAFC;
    }

    /* Vector Diagrams */
    .diagram-card {
      margin: 10px 0 12px;
      padding: 9px 10px 8px;
      border: 1px solid #CBD5E1;
      border-radius: 9px;
      background: #FFFFFF;
      break-inside: avoid;
    }
    .diagram-card__head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 7px;
    }
    .diagram-badge {
      padding: 2px 8px;
      border-radius: 4px;
      background: #0F294A;
      color: #FFFFFF;
      font-size: 7.8pt;
      font-weight: 700;
    }
    .diagram-title {
      font-size: 9pt;
      font-weight: 700;
      color: #0F294A;
    }

    /* Real UI Screenshots */
    .shot-card {
      margin: 9px 0 12px;
      break-inside: avoid;
    }
    .shot-frame {
      border: 1px solid #CBD5E1;
      border-radius: 8px;
      overflow: hidden;
      background: #FFFFFF;
    }
    .shot-chrome {
      height: 19px;
      background: #F1F5F9;
      border-bottom: 1px solid #E2E8F0;
      display: flex;
      align-items: center;
      padding: 0 9px;
      gap: 4.5px;
    }
    .dot {
      width: 6.5px;
      height: 6.5px;
      border-radius: 50%;
      display: inline-block;
    }
    .dot--r { background: #F87171; }
    .dot--y { background: #FBBF24; }
    .dot--g { background: #34D399; }
    .shot-chrome__title {
      margin-left: 6px;
      font-size: 7.2pt;
      color: #64748B;
      font-weight: 600;
    }
    .shot-frame img {
      display: block;
      width: 100%;
      height: auto;
      max-height: 112mm;
      object-fit: contain;
      background: #FFFFFF;
    }
    .shot-card figcaption {
      margin-top: 5px;
      font-size: 8.3pt;
      color: #475569;
      line-height: 1.45;
      display: flex;
      align-items: baseline;
      gap: 6px;
    }
    .fig-num {
      flex-shrink: 0;
      padding: 1px 6px;
      border-radius: 3.5px;
      background: #E0E7FF;
      color: #1E40AF;
      font-weight: 700;
      font-size: 7.8pt;
    }

    /* ================= STANDALONE CHEAT SHEET (APPENDIX B) ================= */
    .cheat-page {
      padding-top: 0;
    }
    .cheat-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 16px;
      border-radius: 9px;
      background: linear-gradient(120deg, #0F294A 0%, #0052D9 100%);
      color: #FFFFFF;
      margin-bottom: 12px;
    }
    .cheat-header__badge {
      font-size: 7.8pt;
      font-weight: 700;
      color: #BFDBFE;
      letter-spacing: 0.8px;
    }
    .cheat-header h2 {
      margin: 2px 0 0;
      font-size: 16pt;
      letter-spacing: 0.5px;
    }
    .cheat-header__meta {
      text-align: right;
      font-size: 8.2pt;
      color: #DBEAFE;
      line-height: 1.5;
    }
    .cheat-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 11px;
    }
    .cheat-box {
      padding: 10px 12px;
      border-radius: 8px;
      background: #FFFFFF;
      border: 1px solid #CBD5E1;
      border-top: 3.5px solid #0052D9;
    }
    .cheat-box--amber { border-top-color: #D97706; }
    .cheat-box--navy { border-top-color: #0F294A; }
    .cheat-box--emerald { border-top-color: #059669; }
    .cheat-box h3 {
      margin: 0 0 6px;
      padding: 0;
      border: none;
      font-size: 9.8pt;
      color: #0F294A;
    }
    .cheat-box ul {
      margin: 0;
      padding-left: 15px;
      font-size: 8.3pt;
      line-height: 1.52;
    }
    .cheat-box li {
      margin-bottom: 4px;
      color: #334155;
    }
    .cheat-flow-strip {
      padding: 10px 12px;
      border-radius: 8px;
      background: #F8FAFC;
      border: 1px solid #CBD5E1;
      margin-bottom: 11px;
    }
    .cheat-flow-strip__title {
      font-size: 9.2pt;
      font-weight: 700;
      color: #0F294A;
      margin-bottom: 7px;
    }
    .cheat-steps {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      font-size: 8pt;
    }
    .cheat-steps span {
      padding: 4px 7px;
      border-radius: 5px;
      background: #EFF6FF;
      border: 1px solid #BFDBFE;
      color: #1E3A8A;
      font-weight: 700;
    }
    .cheat-steps small {
      font-weight: 500;
      color: #059669;
    }
    .cheat-steps em {
      font-style: normal;
      color: #64748B;
      font-weight: 700;
    }
    .cheat-routes {
      margin-top: 6px;
      font-size: 8.2pt;
    }
  </style>
</head>
<body>
  <!-- ================= COVER PAGE ================= -->
  <section class="cover-page">
    <div class="cover-grid"></div>
    <svg class="cover-accent-svg" viewBox="0 0 360 360" xmlns="http://www.w3.org/2000/svg">
      <rect x="30" y="30" width="300" height="300" rx="18" fill="none" stroke="#93C5FD" stroke-width="2"/>
      <rect x="64" y="64" width="232" height="232" rx="12" fill="none" stroke="#60A5FA" stroke-width="1.5" stroke-dasharray="8 6"/>
      <line x1="30" y1="180" x2="330" y2="180" stroke="#93C5FD" stroke-width="1"/>
      <line x1="180" y1="30" x2="180" y2="330" stroke="#93C5FD" stroke-width="1"/>
      <circle cx="180" cy="180" r="72" fill="none" stroke="#DBEAFE" stroke-width="2"/>
    </svg>

    <div>
      <div class="cover-top">
        <div class="cover-brand">
          <div class="cover-logo">建</div>
          <div>
            <div class="cover-brand-name">建工智管</div>
            <div class="cover-brand-sub">ENTERPRISE CONSTRUCTION PROJECT MANAGEMENT</div>
          </div>
        </div>
        <div class="cover-edition">2026.12 统一工作台最新版</div>
      </div>

      <div class="cover-hero">
        <div class="cover-kicker">实战操作指南 · CONTRACT DEPARTMENT</div>
        <h1 class="cover-title">合同部实战操作指南</h1>
        <p class="cover-subtitle">
          面向合同员与合同部主管的标准化作业手册：完整覆盖四类合同隔离口径、新签审批与双签归档、已签补录、历史接管、结算复核与付款第 4 节点把关。
        </p>
        <div class="cover-roles">
          <span class="cover-role-chip">适用岗位 ① 合同员（起草 · 录入 · 传件 · 跟踪）</span>
          <span class="cover-role-chip">适用岗位 ② 合同部主管（审核 · 归档生效 · 模板库）</span>
        </div>
      </div>

      <div class="cover-metrics">
        <div class="cover-metric">
          <div class="cover-metric__num">8 章</div>
          <div class="cover-metric__lbl">覆盖合同部全业务闭环</div>
        </div>
        <div class="cover-metric">
          <div class="cover-metric__num">26 张</div>
          <div class="cover-metric__lbl">真实系统超清界面图解</div>
        </div>
        <div class="cover-metric">
          <div class="cover-metric__num">4 张</div>
          <div class="cover-metric__lbl">矢量流程与资金红线图</div>
        </div>
        <div class="cover-metric">
          <div class="cover-metric__num">TOP 9</div>
          <div class="cover-metric__lbl">高频踩坑补救 + 工位卡</div>
        </div>
      </div>
    </div>

    <div class="cover-footer">
      <div>
        <div><strong>全脱敏教学示范工程</strong>：星海科创园综合楼施工项目（<code>JGXM-2026-01</code>）</div>
        <div>文中涉及公司主体、人员姓名、合同编号与金额均为虚构教学案例，与真实生产数据完全隔离。</div>
      </div>
      <div style="text-align:right;">
        <div><strong>内部培训标准版</strong></div>
        <div>A4 竖版 · 矢量高清可打印</div>
      </div>
    </div>
  </section>

  <!-- ================= PAGE 2: TOC & FOUR IRON RULES ================= -->
  <section class="toc-page">
    <div class="toc-header">
      <h2>全书目录与核心铁律</h2>
      <span>TABLE OF CONTENTS &amp; CORE RULES</span>
    </div>

    <div class="toc-grid">
      ${tocHtml}
    </div>

    <div class="legend-bar">
      <strong>全书分工徽章图例：</strong>
      <span class="role-pill role-pill--staff">专员做</span>
      <span class="role-pill role-pill--director">主管审</span>
      <span class="role-pill role-pill--collab">双人配合</span>
      <span class="role-pill role-pill--finance">财务核对</span>
      <span class="role-pill role-pill--seal">综合部用印</span>
      <span class="role-pill role-pill--all">全员查阅</span>
    </div>

    <h3 class="iron-title" style="border:none;padding:0;">进入系统前必背：合同部四条不可逾越铁律</h3>
    <div class="iron-grid">
      <div class="iron-card">
        <div class="iron-card__num">IRON RULE 01</div>
        <h4>四类合同严密隔离，绝不混为一谈</h4>
        <p>表内（<code>HT-</code>）、表外（<code>BW-</code>）、对上（<code>DS-</code>）、业主主合同（纸面号如 <code>YZ-2026-001</code>）各有签字双方与财务归口；<strong>业主主合同绝不是对上合同</strong>。</p>
      </div>
      <div class="iron-card iron-card--2">
        <div class="iron-card__num">IRON RULE 02</div>
        <h4>先归档生效，再结算，后付款</h4>
        <p>未完成双方签章归档确认的合同不能登记结算；未经合同部主管复核确认的结算单，在付款工作台绝对无法发起付款申请。</p>
      </div>
      <div class="iron-card iron-card--3">
        <div class="iron-card__num">IRON RULE 03</div>
        <h4>付款审批通过 ≠ 已付款</h4>
        <p>审批通过仅进入「已批待付」，须出纳另行实付并传凭证；<strong>表外合同拦截我方出纳出款，对上合同严禁发起任何对外付款</strong>。</p>
      </div>
      <div class="iron-card iron-card--4">
        <div class="iron-card__num">IRON RULE 04</div>
        <h4>合同生效后不可原地篡改</h4>
        <p>未签正式变更须走 5 节点变更审批与用印归档；线下已双签的补充协议须走「补充/变更」通道并由合同部主管复核留痕。</p>
      </div>
    </div>

    <div class="demo-disclaimer">
      <strong>教学示范项目导读：</strong>本书所有实操截图均在 100% 隔离的演示环境中按真实业务闭环实跑生成，以「星海科创园综合楼施工项目（<code>JGXM-2026-01</code>）」为主线，由合同员 <strong>林小晴</strong> 与合同部主管 <strong>陈明远</strong> 协同串起中恒建设（我方）、华筑建工（施工企业）、星海高新开发建设（业主）及 5 家下游合作单位的完整作业流程。
    </div>
  </section>

  <!-- ================= CHAPTERS 1-8 & APPENDICES ================= -->
  ${renderedSections.join("\n")}
</body>
</html>`;
}

async function main() {
  const mdText = await fsp.readFile(manualMdPath, "utf8");
  await fsp.mkdir(outputDir, { recursive: true });
  await fsp.mkdir(previewDir, { recursive: true });

  const fullHtml = buildHtml(mdText);
  await fsp.writeFile(outputHtmlPath, fullHtml, "utf8");
  console.log(`✓ 已生成打印版 HTML：${outputHtmlPath}`);

  // Split cover vs body cleanly so Cover Page 1 has ZERO browser header/footer chrome!
  const splitMarker = "<!-- ================= PAGE 2: TOC & FOUR IRON RULES ================= -->";
  const bodyStartIdx = fullHtml.indexOf("<!-- ================= COVER PAGE ================= -->");
  const splitIdx = fullHtml.indexOf(splitMarker);
  if (bodyStartIdx < 0 || splitIdx < 0) {
    throw new Error("未找到封面与正文切分标记");
  }
  const htmlHead = fullHtml.slice(0, bodyStartIdx);
  const coverSection = fullHtml.slice(bodyStartIdx, splitIdx);
  const bodySections = fullHtml.slice(splitIdx);

  const coverHtml = `${htmlHead}${coverSection}</body></html>`;
  const bodyHtml = `${htmlHead.replace("@page :first {\n      margin: 0;\n    }", "")}${bodySections}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const coverPage = await browser.newPage({ viewport: { width: 1200, height: 1697 } });
    await coverPage.setContent(coverHtml, { waitUntil: "networkidle" });
    await coverPage.evaluate(async () => { await document.fonts.ready; });
    const coverPdfBuf = await coverPage.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: 0, right: 0, bottom: 0, left: 0 }
    });
    await coverPage.close();

    const bodyPage = await browser.newPage({ viewport: { width: 1200, height: 1697 } });
    await bodyPage.setContent(bodyHtml, { waitUntil: "networkidle" });
    await bodyPage.evaluate(async () => { await document.fonts.ready; });
    const bodyPdfBuf = await bodyPage.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      tagged: true,
      outline: true,
      headerTemplate: `
        <div style="width:100%;font-size:7.5pt;color:#64748B;font-family:'PingFang SC','Microsoft YaHei',sans-serif;padding:0 15mm;display:flex;justify-content:space-between;align-items:center;border-bottom:0.5px solid #E2E8F0;padding-bottom:3px;">
          <span>建工智管 · 合同部实战操作指南</span>
          <span>合同员 &amp; 合同部主管标准化作业手册</span>
        </div>`,
      footerTemplate: `
        <div style="width:100%;font-size:7.5pt;color:#64748B;font-family:'PingFang SC','Microsoft YaHei',sans-serif;padding:0 15mm;display:flex;justify-content:space-between;align-items:center;">
          <span>全脱敏教学版 · 仅作内部实操培训使用</span>
          <span>正文第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span>
        </div>`
    });
    await bodyPage.close();

    const merged = await PDFDocument.create();
    merged.setTitle("建工智管 · 合同部实战操作指南");
    merged.setSubject("合同员与合同部主管标准化操作手册（2026.12 统一工作台版）");
    merged.setAuthor("建工智管");
    merged.setCreator("建工智管文档引擎");

    const coverDoc = await PDFDocument.load(coverPdfBuf);
    const bodyDoc = await PDFDocument.load(bodyPdfBuf);
    const [copiedCover] = await merged.copyPages(coverDoc, [0]);
    merged.addPage(copiedCover);
    const copiedBodyPages = await merged.copyPages(bodyDoc, bodyDoc.getPageIndices());
    for (const p of copiedBodyPages) merged.addPage(p);

    const finalBytes = await merged.save();
    await fsp.writeFile(outputPdfPath, finalBytes);

    const stat = fs.statSync(outputPdfPath);
    console.log(`✅ A4 矢量高清 PDF 已生成：${outputPdfPath} (${merged.getPageCount()} 页, ${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("生成 PDF 失败:", err);
  process.exit(1);
});
