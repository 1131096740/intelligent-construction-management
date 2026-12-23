import { normalizeBusinessAmount, sumBusinessAmounts, type RoleKey } from "@jiangkong/shared-domain";

export type PrincipalReturnStatus = "draft" | "abandoned" | "pending" | "approved" | "partially_paid" | "paid" | "rejected" | "withdrawn";
type Application = {
  status: PrincipalReturnStatus;
  requestedYuan: string;
  approvedYuan: string | null;
  paidYuan: string;
};
type Duty = {
  name: string;
  protocolVersion: 1;
  executionMode: "parallel" | "serial";
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys: RoleKey[];
  roleScopesByRole: Partial<Record<RoleKey, "global" | "project">>;
};

export function principalReturnDuties(projectId: string | null): Duty[] {
  const groups: Array<{ name: string; roleKeys: RoleKey[] }> = [];
  if (projectId) groups.push({ name: "项目经理审批", roleKeys: ["project_manager"] });
  groups.push(
    { name: "综合部主管审批", roleKeys: ["comprehensive_director"] },
    { name: "财务主管审批", roleKeys: ["finance_director"] },
    { name: "董事长或总经理任一人审批", roleKeys: ["general_manager", "chairman"] }
  );
  return groups.map(({ name, roleKeys }) => ({
    name,
    protocolVersion: 1, executionMode: "serial", mode: "any", roleKeys, approvedRoleKeys: [],
    roleScopesByRole: Object.fromEntries(roleKeys.map(role=>[role,role === "project_manager" ? "project" : "global"])),
  }));
}

export function principalReturnAmounts(principalYuan: string, applications: readonly Application[]) {
  const paidYuan = sumBusinessAmounts(applications.map(row => row.paidYuan))!;
  const reservedYuan = sumBusinessAmounts(applications.map(row => {
    if (row.status === "pending") return row.requestedYuan;
    if (row.status === "approved" || row.status === "partially_paid") {
      return sumBusinessAmounts([row.approvedYuan, negative(row.paidYuan)])!;
    }
    return "0.0000";
  }))!;
  const availableYuan = sumBusinessAmounts([principalYuan, negative(paidYuan), negative(reservedYuan)])!;
  return { paidYuan, reservedYuan, availableYuan };
}

function negative(amountYuan: string) {
  return normalizeBusinessAmount(`-${amountYuan}`, { allowNegative: true })!;
}
