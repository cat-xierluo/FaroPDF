import { describe, expect, test } from "vitest";
import { compareReleaseVersions, shouldShowReleaseLog } from "./releaseLog";

describe("版本简报升级条件", () => {
  test("版本号按数值而非字符顺序比较", () => {
    expect(compareReleaseVersions("0.9.1", "0.10.0")).toBe(-1);
    expect(compareReleaseVersions("0.4.1", "0.4.0")).toBe(1);
    expect(compareReleaseVersions("0.4.0", "0.4.0")).toBe(0);
  });

  test("只在开启偏好且已有旧版记录时提示一次", () => {
    expect(shouldShowReleaseLog("0.3.1", "0.4.0", true)).toBe(true);
    expect(shouldShowReleaseLog("0.0.0", "0.4.0", true)).toBe(true);
    expect(shouldShowReleaseLog(undefined, "0.4.0", true)).toBe(false);
    expect(shouldShowReleaseLog("0.4.0", "0.4.0", true)).toBe(false);
    expect(shouldShowReleaseLog("0.4.1", "0.4.0", true)).toBe(false);
    expect(shouldShowReleaseLog("0.3.1", "0.4.0", false)).toBe(false);
  });
});
