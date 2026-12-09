import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspectWholeSitePageActionManifest } from "./lib/whole-site-page-action-manifest.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const web = "apps/web-admin/src";
const page = web + "/pages/contracts/ContractSignedArchiveSection.vue";
const detail = web + "/pages/contracts/ContractDetailPage.vue";
const consumer = web + "/pages/contracts/use-contract-signed-archive.ts";
const barrelApi = web + "/api/core-flow-read.api.ts";
const contractApi = web + "/api/contract-core.api.ts";
const privateFileApi = web + "/api/private-file.api.ts";
const docs = "docs/product/manifests/";
const read = path => readFile(join(root, path), "utf8");
const names = new Set(["archiveSignedContractV2", "fetchContractDetail", "fetchSignedContractArchiveV2Result", "fetchContractChangeEligibility", "uploadPrivateFile"]);
const actionIds = ["contract-generated-archive.confirm", "contract-generated-archive.resume-original"];

async function fixture(t, { transform = s => s, only = null, parentEdit = s => s, routeEdit = route => route, splitApiFile = null } = {}) {
  const isolated = await mkdtemp(join(tmpdir(), "jg-generated-archive-action-"));
  t.after(() => rm(isolated, { recursive: true, force: true }));
  const write = async (path, value) => {
    await mkdir(dirname(join(isolated, path)), { recursive: true });
    await writeFile(join(isolated, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  const readJson = async path => JSON.parse(await read(path));
  const [webValue, nestValue, registryValue] = await Promise.all([
    readJson(docs + "web-api-wrappers.json"), readJson(docs + "nest-business-routes.json"), readJson(docs + "web-page-actions.registry.json")
  ]);
  const wrappers = webValue.wrappers.filter(w => names.has(w.name)).map(w => ({
    ...w,
    apiFile: splitApiFile ?? (w.name === "uploadPrivateFile" ? privateFileApi : contractApi),
    productionConsumers: [consumer], testConsumers: [], unreachableConsumers: []
  }));
  assert.equal(wrappers.length, names.size);
  const keys = new Set(wrappers.flatMap(w => w.requests.map(r => r.normalizedKey)));
  const routes = nestValue.routes.filter(r => keys.has(r.normalizedKey)).map(routeEdit);
  const actions = registryValue.actions
    .filter(row => actionIds.includes(row.id) && (only === null || row.id === only))
    .map(row => ({
      ...row,
      wrappers: row.wrappers.map(w => ({
        ...w,
        apiFile: splitApiFile ?? (w.name === "uploadPrivateFile" ? privateFileApi : contractApi)
      }))
    }));
  assert.equal(actions.length, only === null ? 2 : 1);
  const writes = [
    write(web + "/main.ts", 'import { createApp } from "vue"; import { router } from "./routes"; createApp({}).use(router);'),
    write(web + "/routes/index.ts", 'import { createRouter } from "vue-router"; import { webAdminRoutes } from "./route-records"; export const router = createRouter({ history: {}, routes: webAdminRoutes });'),
    write(web + "/routes/route-records.ts", 'export const webAdminRoutes = [{ path: "/合同管理/:contractId", component: () => import("../pages/contracts/ContractDetailPage.vue") }];'),
    read(page).then(source => write(page, source)),
    read(consumer).then(transform).then(source => write(consumer, source)),
    read(detail).then(parentEdit).then(source => write(detail, source)),
    ...[web + "/api/api-fetch.ts", web + "/auth/auth.store.ts", web + "/api/error-message.ts",
      web + "/pages/contracts/contract-detail.config.ts", web + "/pages/contracts/contract-change.state.ts",
      "packages/shared-domain/src/permissions.ts"].map(path => read(path).then(source => write(path, source))),
    write(docs + "web-page-actions.registry.json", { schemaVersion: 1, actions }),
    write(docs + "web-api-wrappers.json", {
      ...webValue, wrappers, blockers: {}, authTransportExceptions: [],
      evidence: { productionModuleCount: splitApiFile ? 13 : 14, reachableProductionModuleCount: splitApiFile ? 13 : 14 }
    }),
    write(docs + "nest-business-routes.json", { schemaVersion: 1, authorizationScope: "guard_metadata_only", routes })
  ];
  if (splitApiFile) {
    writes.push(
      Promise.all([read(contractApi), read(privateFileApi)]).then(([c, p]) => write(splitApiFile, c + "\n" + p)),
      write(barrelApi, `export * from "./${splitApiFile.split("/").at(-1).replace(/\.ts$/, "")}";\n`)
    );
  } else {
    writes.push(
      read(contractApi).then(source => write(contractApi, source)),
      read(privateFileApi).then(source => write(privateFileApi, source)),
      write(barrelApi, 'export * from "./contract-core.api";\nexport * from "./private-file.api";\n')
    );
  }
  await Promise.all(writes);
  return inspectWholeSitePageActionManifest({ root: isolated });
}

function uncovered(manifest, wrapper) {
  return manifest.blockers.uncoveredMutationWrappers.some(row => row.wrapper === wrapper && row.sourceFile === consumer);
}

test("proves generated archive confirmation and same-key continuation separately", async t => {
  const manifest = await fixture(t);
  for (const id of actionIds) {
    const action = manifest.actions.find(row => row.id === id);
    const requests = id === actionIds[0]
      ? ["POST /contracts/:param/signed-archive", "POST /files"]
      : ["POST /contracts/:param/signed-archive"];
    assert.deepEqual(action?.bindings.map(binding => binding.normalizedKey), requests);
    for (const binding of action.bindings) {
      assert.equal(binding.causalVerified, true, JSON.stringify(manifest.blockers));
      assert.deepEqual(binding.acceptedProductionConsumers, [consumer]);
    }
    assert.equal(action.capability.serverDerived, true);
    assert.equal(action.capability.dominatesTrigger, true);
  }
  assert.equal(uncovered(manifest, "archiveSignedContractV2"), false);
  assert.equal(uncovered(manifest, "uploadPrivateFile"), false);
});

test("proves paired generated archive coverage even after splitting wrappers out of core-flow-read.api.ts", async t => {
  const manifest = await fixture(t, { splitApiFile: `${web}/api/contract-signing.api.ts` });
  assert.equal(uncovered(manifest, "archiveSignedContractV2"), false);
  assert.equal(uncovered(manifest, "uploadPrivateFile"), false);
});

for (const only of actionIds) {
  test("does not clear paired generated archive coverage with only " + only, async t => {
    const manifest = await fixture(t, { only });
    assert.equal(uncovered(manifest, "archiveSignedContractV2"), true);
    assert.equal(uncovered(manifest, "uploadPrivateFile"), only === actionIds[1]);
  });
}

test("rejects a public original-request lookup", async t => {
  const manifest = await fixture(t, {
    routeEdit: route => route.normalizedKey === "GET /contracts/:param/archive-requests/:param"
      ? { ...route, authentication: "public", isPublic: true, guardAuthorization: "public" }
      : route
  });
  assert.equal(uncovered(manifest, "archiveSignedContractV2"), true);
});
