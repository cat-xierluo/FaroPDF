import { describe, expect, test } from "vitest";
import { parseImagePages } from "./ReaderImageExport";

describe("图片导出页码", () => {
  test("保留页序并去重", () => expect(parseImagePages("3,1-2,3", 5)).toEqual([3, 1, 2]));
  test.each(["0", "6", "3-2", "1,,2", "1-1000000", "1.5"])("拒绝非法范围 %s", input => {
    expect(() => parseImagePages(input, 5)).toThrow();
  });
});
