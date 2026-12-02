'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const root='/qualification';
const pins={
  'workspace/apps/web-admin/playwright.template-workbench-real.config.ts':'6b389c710266bfdc15f299b7e8a87de5a530eb79d91fabd88ca87f15e3f300c8',
  'workspace/apps/web-admin/e2e/template-workbench-real.e2e.ts':'17dcd6f2c44525f3e2805f0bc8d6ecf8c2055aefb270a4a2e95f027af5a12f7f',
  'workspace/services/api/src/settlement/settlement-template-workbench.owned290.http.pg.spec.ts':'3b3e9e5a01a4aa53b4f7c1e95ae536e33fc1e2202c11ceddf2041a64cf632c81',
  'task12-pol109-stage-browser.cjs':'8adbaf1cd69af3d8154f163c490922bf5a5150ae8b21d3f705389282babbe71f',
  'task12-pol115-workbench-ci.cjs':'0071cd96f0e6b5b89a9220c75a72b3e8ac9acb81e61cfbf01c32019890ec0af3',
  'issue430-approval-sms-ci.cjs':'0d712711cf42eae7a05f1e78a621c640593ff35155896dc59529c7390382e5d2',
  'browser-preflight.cjs':'2f8483b2a066cd5b0024492a3ec8b6f41f8c2dd06714b226cd4b2e6038720ce3',
};
function verifyInputs(readInput = name => readFileSync(join(root,name))){
  for(const [name,digest] of Object.entries(pins))
    assert.equal(createHash('sha256').update(readInput(name)).digest('hex'),digest,name);
}
module.exports={verifyInputs,pins};
