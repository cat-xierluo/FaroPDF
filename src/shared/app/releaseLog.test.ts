// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, PDFPage } from "pdf-lib";
import { describe, expect, test, vi } from "vitest";
import { dutyIntro, dutySectionTitles, makeReleaseLog, oceanPlanetDots, readVersionEntry } from "../../../config/releaseLog";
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

describe("值班记录事实与原创封面", () => {
  test("实际 v0.4.1 清单按条目计数，期号和日期来自既有版本记录", () => {
    const changelog = readFileSync(resolve(process.cwd(), "CHANGELOG.md"), "utf8");
    const release = readVersionEntry(changelog, "0.4.1");
    expect(release.date).toBe("2027-01-02");
    expect(release.episode).toBe(5);
    expect(release.counts).toEqual({ Added: 2, Changed: 4, Fixed: 8, Security: 0, Other: 0 });
    expect(release.total).toBe(14);
    expect(release.lines.filter(line => line.kind === "item")).toHaveLength(14);
    expect(dutyIntro("0.4.1", release)).toEqual([
      "值班记录 v0.4.1 · 第 5 期 · 2027-01-02",
      "本班次共登记 14 项：新增 2、调整 4、修复 8。",
      "安全通报 0 项。",
    ]);
    expect(dutySectionTitles).toEqual({
      Added: "本班次新增", Changed: "本班次调整", Fixed: "本班次修复", Security: "本班次安全通报",
    });
    expect(readVersionEntry(changelog, "0.2.0").episode).toBe(1);
  });

  test("只计本版实际条目；空节、未知节、未发布和同日版本不混淆", () => {
    const changelog = [
      "## [Unreleased]", "### Added", "- 不计",
      "## [1.1.0] - 2027-01-02", "- 无分节条目", "### Added", "- **原文** `code`", "- Added",
      "### Changed", "-   ", "### Fixed", "* 修复正文", "### Security",
      "### Known Issues", "- 其他事项",
      "## [1.0.0] - 2027-01-02", "### Security", "- 旧版条目",
    ].join("\r\n");
    const release = readVersionEntry(changelog, "1.1.0");
    expect(release.episode).toBe(2);
    expect(release.counts).toEqual({ Added: 2, Changed: 0, Fixed: 1, Security: 0, Other: 2 });
    expect(release.total).toBe(5);
    expect(release.lines.filter(row => row.kind === "item").map(row => row.text)).toEqual(["无分节条目", "原文 code", "Added", "修复正文", "其他事项"]);
    expect(dutyIntro("1.1.0", release)[2]).toBe("安全通报 0 项，其他 2 项。");
    const empty = readVersionEntry("## [2.0.0]\n### Added\n### Security", "2.0.0");
    expect(empty.total).toBe(0);
    expect(dutyIntro("2.0.0", empty)).toEqual([
      "值班记录 v2.0.0 · 第 1 期 · 日期未登记",
      "本班次共登记 0 项：新增 0、调整 0、修复 0。",
      "安全通报 0 项。",
    ]);
    expect(() => readVersionEntry("## [1.0.0]", "2.0.0")).toThrow("Missing version entry");
    expect(() => readVersionEntry("## [1.0.0]\n## [1.0.0]", "1.0.0")).toThrow("Duplicate version entry");
  });

  test("海洋星球使用密集确定性点阵塑造体积，边缘渐细而非硬轮廓", () => {
    const dots = oceanPlanetDots();
    expect(oceanPlanetDots()).toEqual(dots);
    expect(dots.length).toBeGreaterThan(3200);
    const core = dots.filter(p => Math.hypot(p.x, p.y) < 60);
    const edge = dots.filter(p => Math.hypot(p.x, p.y) > 66);
    expect(edge.length).toBeGreaterThan(180);
    const mean = (points: typeof dots, key: "size" | "opacity") => points.reduce((sum, p) => sum + p[key], 0) / points.length;
    expect(mean(edge, "size")).toBeLessThan(mean(core, "size"));
    expect(mean(edge, "opacity")).toBeLessThan(mean(core, "opacity"));
    expect(new Set(dots.map(p => p.size)).size).toBeGreaterThan(20);
    for (const p of dots) {
      expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(70 + 1e-9);
      expect(p.size).toBeGreaterThan(.3);
      expect(p.size).toBeLessThan(1.1);
      expect(p.opacity).toBeGreaterThan(0);
      expect(p.opacity).toBeLessThanOrEqual(1);
    }
  });

  test("实际 PDF 仅绘制球体点阵，分节和页码正确，长条目分页不截断", async () => {
    const font = readFileSync(resolve(process.cwd(), "assets/fonts/SourceHanSansSC-Regular.otf"));
    const items = Array.from({ length: 35 }, (_, i) => "条目 " + (i + 1) + "：" + "保留真实更新说明。".repeat(8));
    const changelog = [
      "## [1.2.3] - 2027-01-02", "### Added", ...items.map(item => "- " + item),
      "### Changed", "- Added", "### Fixed", "- 修复正文", "### Security", "- 安全正文",
    ].join("\n");
    const drawCircle = vi.spyOn(PDFPage.prototype, "drawCircle");
    const drawText = vi.spyOn(PDFPage.prototype, "drawText");
    try {
      const bytes = await makeReleaseLog("1.2.3", changelog, font);
      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPageCount()).toBeGreaterThan(1);
      expect(drawCircle.mock.calls.map(([options]) => ({ x: options?.x, y: options?.y, size: options?.size, opacity: options?.opacity }))).toEqual(
        oceanPlanetDots().map(p => ({ x: 453 + p.x, y: 657 + p.y, size: p.size, opacity: p.opacity })),
      );
      const drawn = drawText.mock.calls.map(([text]) => text);
      for (const title of Object.values(dutySectionTitles)) expect(drawn).toContain(title);
      expect(drawn).toContain("Added"); // content never becomes a section
      expect(drawn).toContain("本班次共登记 38 项：新增 35、调整 1、修复 1。");
      expect(drawn).toContain("安全通报 1 项。");
      expect(drawn.some(row => row.startsWith("条目 35："))).toBe(true);
      expect(drawn).toContain("试着搜索「值班记录」，选中更新说明，再用高亮标记。");
      expect(drawn).toContain("从设置的关于页可重新打开本期；原始文件保持独立。");
      expect(drawn.filter(row => row === "索拉里斯星观测站 · 值班记录 · 第 1 期 / FaroPDF 1.2.3")).toHaveLength(pdf.getPageCount());
      for (const [text, options] of drawText.mock.calls) {
        expect(options?.y).toBeGreaterThan(0);
        expect(options?.y).toBeLessThan(842);
        if (options?.font && options.size && options.x !== undefined) {
          expect(options.x + options.font.widthOfTextAtSize(text, options.size)).toBeLessThanOrEqual(595);
        }
      }
    } finally { drawCircle.mockRestore(); drawText.mockRestore(); }
  }, 60_000);
});
