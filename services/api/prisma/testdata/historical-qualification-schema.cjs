"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { after } = require("node:test");

// The 259/261/262 qualification models share this exact pre-transfer schema.
const blob = "f19b0fa4cf99e0871b642f845c267c7850958041";
const sha256 = "60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4";
const historicalMigrationCount = 262;
let schema;

function historicalQualificationSchema() {
  if (schema === undefined) {
    schema = execFileSync("git", ["cat-file", "blob", blob], { cwd: path.resolve(__dirname, "../../../..") });
    assert.equal(createHash("sha256").update(schema).digest("hex"), sha256, "the historical qualification schema blob changed");
  }
  return Buffer.from(schema);
}

function historicalQualificationSchemaHash() {
  historicalQualificationSchema();
  return sha256;
}

let restoreSchema;
function useHistoricalQualificationSchemaFile(registerCleanup = after) {
  if (restoreSchema) return;
  const current = path.resolve(__dirname, "../schema.prisma");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-qualified-schema-"));
  const fixture = path.join(directory, "schema.prisma");
  fs.writeFileSync(fixture, historicalQualificationSchema(), { mode: 0o600, flag: "wx" });
  // The TLS installer correction belongs to the later candidate. Historical
  // 259/261/262 models must still read the original fixed migration blobs.
  const historicalCommit = "37da07d23d38f55ab7395d0ca7667cba4fa7524d";
  const historicalMigrations = [
    ["20261108220000_contract_archive_v2_authority","296c6e2f502bc782bd83ab59190505e27b80623d1da1a3b6dddb72c414eb686f"],
    ["20261109100000_contract_direct_pending_input_v1","2ca118b29e8e75745a1ac7d6f8de3fbfa70fa5774b3d95c48c6119caff8b316a"],
    ["20261109190000_contract_direct_archive_dispatch_install_v1","d703c2ff991dfd3b3443e457b12ee8871e6ecab581161909f7613475f12cd0cd"],
    ["20261109210000_contract_upward_pending_create_dispatch_install_v1","a9c91342077c780520192d6dc180c92085216e20423f190b3a702458fbc69db9"],
    ["20261109220000_contract_direct_archive_completion_dispatch_install_v1","33d3a0e708630883d46acf375b8a2bd7717fad39f37c010c65e451ecfb573aab"],
    ["20261110010000_contract_upward_pending_save_dispatch_install_v1","cf9c4835a7c726ffd3b1e198e0b2b99573249deecf72aa87205f8ff6623cb6b3"],
    ["20261110020000_contract_direct_archive_intent_source_v1","09900a08a88a9de8e0baebe884d6784f0dded7169f2795bcf63159a6cbd47b4b"],
    ["20261110030000_contract_direct_archive_generations_v1","b8c05a58a770fd49d12a0de8a4c55b70c81264579568c26eb58537654b351a1d"],
    ["20261110040000_contract_generated_upward_authority_v1","608e5ae3a4922eb3330b87bbb2a610d22318d4d7377faf680404a752148d7175"],
    ["20261110050000_contract_generated_upward_seal_completion_v1","bde50b260ce53ae8cc5971854a03804f769ae99b98bea25113839a8f1302bc62"],
    ["20261110060000_contract_generated_archive_originals_v1","f9ed3bb5c2c765277a99eb968cbe5fff0d2a4c158b570d89374d9bbfabb58186"],
    ["20261110070000_contract_generated_archive_completion_v1","a9cb9f70ca510cc1b51557c0fb80a32178ba371549f9dc39e0744252f686f1f6"],
    ["20261110090000_contract_generated_archive_version_transition_v1","b6c676a6763d00f6b42f54dd71ac193f6ca92c2feb4c7662c35ec9ddabfa9bf6"],
    ["20261110100000_contract_generated_archive_write_authority_v1","c3ed20f242e92253114142e75de7c2a657cc4f38cf03cf4ad2eea1f3950c6ac6"],
    ["20261110180000_contract_direct_archive_upward_intent_issuance_v2","a78c80084af9a23a9070f2ae3ef38e2a27920896bd231f074d8b832c4acf3862"],
    ["20261111000000_contract_direct_archive_outside_operating_intent_v2","74dbdd68b861e938f05ef0ed97c836d73c9f35885f4b8e654cd05ae9e600ca72"],
    ["20261111100000_contract_direct_upward_execution_source_v2","9d42f45d82b7e215c194eeee318d2866157042626f64e1aef8f1ec1ca95feb7c"],
    ["20261111020000_contract_direct_archive_outside_operating_read_v2","cdb9d483994de0d4f160a22827c6fd0e7807a2d9e4032c8e5e0a06dfc18b7e35"],
    ["20261111040000_contract_direct_archive_outside_operating_parent_dispatch_v2","a4a6dd4ec8bd8e9ca70897ed007fb01abe3ffccfcfe64797e099b29aca2c1ac1"],
    ["20261111050000_contract_direct_archive_outside_operating_slot_dispatch_v2","68fdb30a31a14865e850fd9638a1a78decbfbc2fe183b7f3dacc53cfad616248"],
    ["20261111060000_contract_direct_archive_outside_operating_version_dispatch_v2","22d0533864c33488bdb8d360527136133c3665bf0bd4b78aa63eeeca38342b1e"],
    ["20261111065000_contract_direct_archive_outside_operating_runtime_tls_v2","0d078f8acd48ebf4058dc637ed5e093c247a3df4e3bab655d39d7fc867b3b47b"],
    ["20261111070000_contract_direct_archive_outside_operating_assignment_lock_v2","963ea8a946fe7ff17b2589c0492d92822c6ed5aa1b1cec6099cc2e98ffd10751"],
    ["20261111082000_contract_direct_outside_operating_reference_clock_v2","c6362d1f1dc687cbbe30440d72750028d68ed6e37e17c1e4f127c8100a8d4bfa"],
    ["20261111084000_contract_direct_archive_outside_operating_pair_v2","1bed14bfe7adb6aa6936e311c3e6885f73fe7751b0abe1fa72815af3b67182e2"],
    ["20261111086000_contract_direct_outside_operating_archive_completion_v2","aae783369ecd4dd9527ec4c94cd5f6a85f0c10431be9aadfe45c0fdfdf27c169"],
    ["20261111088000_contract_direct_archive_outside_operating_generation_dispatch_v2","082f7a7feaf135a24cf4b001deac9d977b37495e7562428488e596f02ca545d7"],
    ["20261111090000_contract_direct_archive_outside_operating_claim_completion_v2","4bad3d66ac39d5e56ffb4c2690f7f86d339f3b670dd5f879c53177285e256d20"],
    ["20261111094000_contract_direct_outside_operating_nonce_bridge_v2","f2ba3618e43c569e85f8ac6887c2157ab22f6a8dcdf0cfd3a02b2b10c160babd"],
    ["20261111096000_contract_direct_outside_operating_basis_bridge_v2","b7c3e3416ec80361df0c96b8d16547362a0d4b839580d06d1925a3889b1fe1a2"],
    ["20261111120000_contract_direct_upward_closure_source_v2","cd077d45c8b72cf5c0453af54d72cce605f850fbbd000cde95ad3e4a4d071597"],
    ["20261111140000_contract_direct_upward_retention_acl_source_v3","03fb063d22eec31cefdc34ce2561f6e6acacc9c335d680d86aef70ed3c4eeb5f"],
    ["20261118120000_contract_upward_projection_source_forward","0c047bd2103ba25a06e3537314d51ae3fc671bccc48bab8ab573cf473fb76fbd"],
  ];
  const redirected = new Map([[current, fixture]]);
  const profileBytes = execFileSync("git", ["show", `${historicalCommit}:services/api/prisma/task16-current259-profile.cjs`], { cwd: path.resolve(__dirname, "../../../..") });
  assert.equal(createHash("sha256").update(profileBytes).digest("hex"), "c495346c3ee93349c395eadb0f4ed5b7ecd943a0549ced19464285b8f2589661");
  const oldProfile = path.join(directory, "task16-current259-profile.cjs");
  fs.writeFileSync(oldProfile, profileBytes, { mode: 0o600, flag: "wx" });
  redirected.set(path.resolve(__dirname, "../task16-current259-profile.cjs"), oldProfile);
  for (const [name, digest] of historicalMigrations) {
    const relative = `services/api/prisma/migrations/${name}/migration.sql`;
    const bytes = execFileSync("git", ["show", `${historicalCommit}:${relative}`], { cwd: path.resolve(__dirname, "../../../..") });
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, "historical migration blob changed");
    const file = path.join(directory, `${name}.sql`);
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
    redirected.set(path.resolve(__dirname, `../migrations/${name}/migration.sql`), file);
  }
  const originals = { openSync: fs.openSync, lstatSync: fs.lstatSync, realpathSync: fs.realpathSync, readFileSync: fs.readFileSync };
  const source = file => redirected.get(file) ?? file;
  for (const key of ["openSync", "lstatSync", "readFileSync"]) {
    fs[key] = (file, ...args) => originals[key](source(file), ...args);
  }
  // The candidate path remains the historical model's logical schema path;
  // all actual FD/lstat checks above inspect the same sealed temporary file.
  fs.realpathSync = Object.assign((file, ...args) => {
    const result = originals.realpathSync(source(file), ...args);
    return redirected.has(file) ? file : result;
  }, { native: originals.realpathSync.native });
  restoreSchema = () => {
    Object.assign(fs, originals);
    fs.rmSync(directory, { recursive: true, force: true });
    restoreSchema = undefined;
  };
  registerCleanup(() => restoreSchema?.());
}

module.exports = { historicalQualificationSchema, historicalQualificationSchemaHash, historicalMigrationCount, useHistoricalQualificationSchemaFile };
