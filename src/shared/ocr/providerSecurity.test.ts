import { describe, expect, test } from "vitest";
import { canonicalLocalOcrEndpoint, inferOcrServiceDeployment, isAllowedOcrEndpoint } from "./providerSecurity";

describe("OCR 本地部署元数据的严格范围（不改变上传确认）", () => {
  test.each([
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://[::1]:8888/", "http://[::1]:8888"],
    ["http://127.0.0.1:8080/api-v1/", "http://127.0.0.1:8080/api-v1"],
  ])("仅规范回环地址 %s", (endpoint, expected) => {
    expect(canonicalLocalOcrEndpoint(endpoint)).toBe(expected);
    expect(inferOcrServiceDeployment(endpoint, undefined)).toBe("local");
    expect(inferOcrServiceDeployment(endpoint, "cloud")).toBe("cloud");
    expect(inferOcrServiceDeployment(endpoint, "unknown")).toBe("cloud");
  });

  test.each([
    "http://localhost:8080", "https://127.0.0.1:8080", "http://127.0.0.1", "http://127.0.0.1:0",
    "http://127.0.0.1:08080", "http://127.0.0.1:65536", "http://127.0.0.1:8080//", "http://127.0.0.1:8080/api/..",
    "http://127.0.0.1:8080/api?x=1", "http://127.0.0.1:8080/api#x", "http://127.0.0.1:8080/%61", " http://127.0.0.1:8080",
    "https://fixture.example.test/api",
  ])("不推进为本地部署 %s", endpoint => {
    expect(canonicalLocalOcrEndpoint(endpoint)).toBeUndefined();
    expect(inferOcrServiceDeployment(endpoint, undefined)).toBe("cloud");
    expect(inferOcrServiceDeployment(endpoint, "local")).toBe("cloud");
  });

  test("既有云端与本机调试 endpoint 校验不变", () => {
    expect(isAllowedOcrEndpoint("https://fixture.example.test/api")).toBe(true);
    expect(isAllowedOcrEndpoint("http://localhost:8080")).toBe(true);
    expect(isAllowedOcrEndpoint("http://fixture.example.test/api")).toBe(false);
  });
});
