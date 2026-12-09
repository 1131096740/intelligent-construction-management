import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspectWholeSitePageActionManifest } from "./lib/whole-site-page-action-manifest.mjs";

const sourceRoot = fileURLToPath(new URL("../", import.meta.url));
const web = "apps/web-admin/src";
const page = `${web}/pages/contracts/ContractDetailPage.vue`;
const api = `${web}/api/core-flow-read.api.ts`;
const routePath = "/合同管理/:contractId";
const ids = ["contract-approval.review-approve", "contract-approval.review-reject", "contract-approval.withdraw"];
const registryPath = "docs/product/manifests/web-page-actions.registry.json";
const webManifestPath = "docs/product/manifests/web-api-wrappers.json";
const nestManifestPath = "docs/product/manifests/nest-business-routes.json";
const source = path => readFile(join(sourceRoot, path), "utf8");
const fromSource = async path => JSON.parse(await source(path));

async function fixture(t, { pageEdit = text => text, routeEdit = route => route, splitApiFile = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), "jgzg-approval-page-action-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (path, data) => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, typeof data === "string" ? data : JSON.stringify(data));
  };
  const registry = await fromSource(registryPath);
  const webManifest = await fromSource(webManifestPath);
  const nestManifest = await fromSource(nestManifestPath);
  const names = ["fetchContractDetail", "executeContractApprovalReviewAction", "executeContractApprovalWithdrawalAction"];
  const targetApi = splitApiFile ?? api;
  const wrappers = webManifest.wrappers
    .filter(wrapper => names.includes(wrapper.name))
    .map(wrapper => ({ ...wrapper, apiFile: targetApi, productionConsumers: [page] }));
  const keys = new Set(wrappers.flatMap(wrapper => wrapper.requests.map(request => request.normalizedKey)));
  const routes = nestManifest.routes.filter(route => keys.has(route.normalizedKey)).map(routeEdit);
  const actions = registry.actions
    .filter(row => ids.includes(row.id))
    .map(row => ({
      ...row,
      wrappers: row.wrappers.map(w => ({ ...w, apiFile: targetApi }))
    }));
  const writes = [
    write(`${web}/main.ts`, 'import { createApp } from "vue"; import { router } from "./routes"; createApp({}).use(router);'),
    write(`${web}/routes/index.ts`, 'import { createRouter } from "vue-router"; import { webAdminRoutes } from "./route-records"; export const router = createRouter({ history: {}, routes: webAdminRoutes });'),
    write(`${web}/routes/route-records.ts`, `export const webAdminRoutes = [{ path: "${routePath}", component: () => import("../pages/contracts/ContractDetailPage.vue") }];`),
    source(page).then(pageEdit).then(text => write(page, text)),
    ...[`${web}/api/api-fetch.ts`, `${web}/components/approval-self-review.config.ts`, `${web}/components/SensitiveActionDialog.vue`, "packages/shared-domain/src/permissions.ts"].map(path => source(path).then(text => write(path, text))),
    write(registryPath, { schemaVersion: 1, actions }),
    write(webManifestPath, {
      schemaVersion: 1, status: "ready", wrappers, blockers: {}, authTransportExceptions: [],
      evidence: { productionModuleCount: splitApiFile ? 9 : 8, reachableProductionModuleCount: splitApiFile ? 9 : 8 },
      scope: webManifest.scope
    }),
    write(nestManifestPath, { schemaVersion: 1, authorizationScope: "guard_metadata_only", routes })
  ];
  if (splitApiFile) {
    writes.push(
      source(api).then(text => write(splitApiFile, text)),
      write(api, `export * from "./${splitApiFile.split("/").at(-1).replace(/\.ts$/, "")}";\n`)
    );
  } else {
    writes.push(source(api).then(text => write(api, text)));
  }
  await Promise.all(writes);
  return inspectWholeSitePageActionManifest({ root });
}

test("certifies approval, rejection and withdrawal from a fresh contract detail GET", async t => {
  const manifest = await fixture(t);
  for (const id of ids) {
    const action = manifest.actions.find(row => row.id === id);
    assert.equal(action.trigger.kind, "event", id);
    assert.equal(action.capability.serverDerived, true, id);
    assert.equal(action.capability.dominatesTrigger, true, id);
    assert.equal(action.bindings[0].causalVerified, true, id);
    assert.deepEqual(action.bindings[0].acceptedProductionConsumers, [page], JSON.stringify(manifest.blockers));
  }
});

test("certifies contract approval actions when wrappers are split out of core-flow-read.api.ts", async t => {
  const manifest = await fixture(t, { splitApiFile: `${web}/api/contract-detail.api.ts` });
  for (const id of ids) {
    const action = manifest.actions.find(row => row.id === id);
    assert.equal(action.capability.serverDerived, true, id);
    assert.equal(action.capability.dominatesTrigger, true, id);
    assert.equal(action.bindings[0].causalVerified, true, id);
  }
});

test("requires the preflight callback's real imported binding without local shadowing", async t => {
  const manifest = await fixture(t, {
    pageEdit: text => {
      const imported = "  prepareContractApprovalReviewAction,";
      assert.ok(text.includes(imported));
      return text.replace(imported, "  prepareContractApprovalReviewAction as originalPrepareReview,")
        .replace("function confirmContractReviewApprove(", "const prepareContractApprovalReviewAction = (input: unknown) => originalPrepareReview(input);\nfunction confirmContractReviewApprove(");
    }
  });
  for (const id of ids.slice(0, 2)) {
    const action = manifest.actions.find(row => row.id === id);
    assert.equal(action.bindings[0].causalVerified, false, id);
    assert.equal(action.capability.dominatesTrigger, false, id);
  }
});

test("retains the existing authorization compatibility gate for a fresh GET", async t => {
  const manifest = await fixture(t, {
    routeEdit: route => route.normalizedKey === "GET /contracts/:param"
      ? { ...route, guardAuthorization: "project_action", requiredProjectAction: "contract.create" }
      : route
  });
  for (const id of ids) {
    const action = manifest.actions.find(row => row.id === id);
    assert.equal(action.bindings[0].causalVerified, true, id);
    assert.equal(action.capability.serverDerived, false, id);
    assert.deepEqual(action.bindings[0].acceptedProductionConsumers, [], id);
  }
});

test("rejects a public detail GET as an approval capability source", async t => {
  const manifest = await fixture(t, {
    routeEdit: route => route.normalizedKey === "GET /contracts/:param"
      ? { ...route, authentication: "public", isPublic: true, guardAuthorization: "public" }
      : route
  });
  for (const id of ids) {
    const action = manifest.actions.find(row => row.id === id);
    assert.equal(action.bindings[0].causalVerified, false, id);
    assert.equal(action.capability.serverDerived, false, id);
  }
});
