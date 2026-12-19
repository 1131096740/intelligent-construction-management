import { validate } from "class-validator";
import { ProjectRosterChangeDto } from "./project-roster-change.dto";

describe("ProjectRosterChangeDto", () => {
  it("accepts non-UUID seed user identifiers aligned with projectId validation", async () => {
    const dto = new ProjectRosterChangeDto();
    dto.operation = "join";
    dto.projectId = "seed-project-jgxm-001";
    dto.userId = "seed-user-contract-director";
    dto.reason = "初始化项目成员";

    const errors = await validate(dto);
    expect(errors).toEqual([]);
  });

  it("rejects blank or over-long userId values", async () => {
    const blank = new ProjectRosterChangeDto();
    blank.operation = "join";
    blank.projectId = "seed-project-jgxm-001";
    blank.userId = "   ";
    blank.reason = "初始化项目成员";
    const blankErrors = await validate(blank);
    expect(blankErrors.map((err) => err.property)).toContain("userId");

    const tooLong = new ProjectRosterChangeDto();
    tooLong.operation = "join";
    tooLong.projectId = "seed-project-jgxm-001";
    tooLong.userId = "u".repeat(129);
    tooLong.reason = "初始化项目成员";
    const longErrors = await validate(tooLong);
    expect(longErrors.map((err) => err.property)).toContain("userId");
  });
});
