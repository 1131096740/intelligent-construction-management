import { randomUUID } from "node:crypto";

type Role = "contract_staff" | "contract_director";
type Result = { status: number; body: unknown };
type Call = (role: Role, path: string, method?: "GET" | "POST", body?: Record<string, unknown>) => Promise<Result>;

/** Uses only the public settlement API for the contract created in this run. */
export async function verifyProjectChainSettlements(input: {
  call: Call; uploadPdf: (role: Role, path: string) => Promise<string>; projectId: string; contractId: string;
}) {
  const { call, uploadPdf, projectId, contractId } = input;
  const base = `/projects/${projectId}/signed-contract-settlements`;
  const selection = { contractKind: "downstream", contractId };
  const picker = await call("contract_staff", `${base}/contracts`);
  expect(picker.status).toBe(200);
  expect(picker.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: contractId, kind: "downstream", relationship: "inside" })]));
  const overview = `${base}/contract-overview?${new URLSearchParams(selection)}`;
  expect(await call("contract_staff", overview)).toMatchObject({ status: 200, body: { confirmedYuan: "0.0000" } });
  async function confirm(amountYuan: string) {
    const fileId = await uploadPdf("contract_staff", base);
    const number = `CHAIN-${randomUUID()}`;
    const saved = await call("contract_staff", base, "POST", { ...selection, number, amountYuan, fileIds: [fileId] });
    expect(saved).toMatchObject({ status: 201, body: { ...selection, number, state: "draft", amountYuan } });
    const draft = saved.body as { id: string; revision: number };
    const submitted = await call("contract_staff", `${base}/${draft.id}/submission`, "POST", { revision: draft.revision });
    expect(submitted).toMatchObject({ status: 201, body: { state: "pending_review" } });
    const pending = submitted.body as { revision: number };
    const reviewed = await call("contract_director", `${base}/${draft.id}/review`, "POST", { revision: pending.revision, decision: "confirm" });
    expect(reviewed).toMatchObject({ status: 201, body: { ...selection, state: "confirmed", amountYuan } });
    return draft.id;
  }
  const positiveId = await confirm("120.0000");
  const negativeId = await confirm("-20.0000");
  expect(await call("contract_staff", overview)).toMatchObject({ status: 200, body: { confirmedYuan: "100.0000" } });
  const basis = await call("contract_staff", overview.replace("/contract-overview?", "/payment-basis?"));
  expect(basis).toMatchObject({ status: 200, body: { confirmedYuan: "100.0000", latestConfirmed: { id: negativeId, amountYuan: "-20.0000" }, downstreamCapacity: { wholeCentLimit: "10000", suspended: false } } });
  return { positiveId, negativeId };
}
