import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { Plugin } from "vite";

const cobalt = rgb(.10, .25, .82), ink = rgb(.06, .14, .25), muted = rgb(.32, .39, .48);

export const dutySectionTitles = {
  Added: "本班次新增",
  Changed: "本班次调整",
  Fixed: "本班次修复",
  Security: "本班次安全通报",
} as const;

type DutySection = keyof typeof dutySectionTitles;
type ReleaseLine = { kind: "section" | "item"; text: string };
type ReleaseEntry = {
  date: string;
  episode: number;
  lines: ReleaseLine[];
  counts: Record<DutySection | "Other", number>;
  total: number;
};

function isDutySection(value: string): value is DutySection {
  return Object.hasOwn(dutySectionTitles, value);
}

export function readVersionEntry(changelog: string, version: string): ReleaseEntry {
  const lines = changelog.split(/\r?\n/);
  // CHANGELOG is newest-first. Number actual version headings from the oldest
  // recorded release, ignoring Unreleased, dates shared by multiple versions,
  // and other top-level headings. No independent issue counter is maintained.
  const headers = lines.flatMap((line, index) => {
    const match = line.match(/^## \[([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\](?: - (.*))?\s*$/);
    return match ? [{ index, version: match[1], date: match[2]?.trim() ?? "" }] : [];
  });
  const at = headers.findIndex(entry => entry.version === version);
  if (at < 0) throw new Error("Missing version entry in CHANGELOG: " + version);
  if (new Set(headers.map(entry => entry.version)).size !== headers.length) {
    throw new Error("Duplicate version entry in CHANGELOG");
  }
  const entry = headers[at];
  const end = lines.findIndex((line, index) => index > entry.index && /^##\s+/.test(line));
  const counts = { Added: 0, Changed: 0, Fixed: 0, Security: 0, Other: 0 };
  let section: DutySection | "Other" = "Other";
  const records: ReleaseLine[] = [];
  // Preserve the existing visual Markdown treatment: only the list prefix and
  // formatting delimiters already stripped by the previous renderer are removed.
  // Count exactly the nonempty bullet records that will be rendered, never titles.
  const plain = (value: string) => value.replace(/\*\*|\x60/g, "");
  for (const line of lines.slice(entry.index + 1, end < 0 ? undefined : end)) {
    const title = line.match(/^### (.*)$/);
    if (title) {
      const text = plain(title[1]);
      const key = text.trim();
      section = isDutySection(key) ? key : "Other";
      records.push({ kind: "section", text });
      continue;
    }
    const bullet = line.match(/^\s*[-*] (.*)$/);
    if (!bullet) continue;
    const text = plain(bullet[1]);
    if (!text.trim()) continue;
    counts[section]++;
    records.push({ kind: "item", text });
  }
  return { date: entry.date, episode: headers.length - at, lines: records, counts,
    total: Object.values(counts).reduce((sum, count) => sum + count, 0) };
}

export function dutyIntro(version: string, release: ReleaseEntry): string[] {
  const { Added, Changed, Fixed, Security, Other } = release.counts;
  return [
    `值班记录 v${version} · 第 ${release.episode} 期 · ${release.date || "日期未登记"}`,
    `本班次共登记 ${release.total} 项：新增 ${Added}、调整 ${Changed}、修复 ${Fixed}。`,
    `安全通报 ${Security} 项${Other > 0 ? `，其他 ${Other} 项` : ""}。`,
  ];
}

/** Original, dense ocean point field. Project waves and illumination onto a
 * sphere, retaining its silhouette with a gently thinning dotted limb.
 * No drawn contour, solid fill, orbit, imported art, or random state. */
export function oceanPlanetDots() {
  const dots: { x: number; y: number; size: number; opacity: number }[] = [];
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const spacing = 2.25, radius = 70;
  for (let iy = -37; iy <= 37; iy++) for (let ix = -32; ix <= 32; ix++) {
    // Staggered fine points give an even field without horizontal banding.
    const hash = ((ix + 40) * 73 + (iy + 40) * 151 + (ix + 40) * (iy + 40) * 19) % 97 / 97;
    const x = (ix + (iy % 2 === 0 ? 0 : .5)) * spacing + (hash - .5) * .29;
    const y = iy * spacing * .866 + (hash - .5) * .19;
    const nx = x / radius, ny = y / radius, radial = Math.hypot(nx, ny);
    if (radial > 1) continue;
    const limb = clamp((1 - radial) / .105);
    if (radial > .935 && hash > .62 + .38 * limb) continue;
    const depth = Math.sqrt(Math.max(0, 1 - radial ** 2));
    // Asymmetric interleaved currents on the curved surface, not parallel
    // latitude lines. The upper-left light and dark far limb give volume.
    const current = .52 * Math.sin(5.6 * nx + 7.2 * ny + 2.6 * Math.sin(3.0 * nx - 2.2 * ny) + 1.4 * depth)
      + .30 * Math.cos(9.0 * nx - 3.4 * ny + 2.1 * depth + 1.8 * Math.sin(4.1 * ny))
      + .18 * Math.sin(13.6 * nx + 10.2 * ny + 2.5 * Math.sin(3.8 * nx));
    const swell = clamp((current + 1) / 2);
    const light = clamp((-.53 * nx + .61 * ny + .59 * depth + 1) / 2);
    const density = clamp(.32 + .72 * swell + .32 * (1 - light));
    const size = Math.round((.46 + .57 * density) * (.70 + .30 * limb) * 100) / 100;
    const opacity = Math.round((.42 + .52 * density) * (.55 + .45 * limb) * 100) / 100;
    dots.push({ x, y, size, opacity });
  }
  return dots;
}

function wrap(text: string, font: PDFFont, size: number, max: number) {
  const lines: string[] = [];
  let line = "";
  // Keep Latin words and version numbers whole; CJK text still breaks per character.
  const tokens = text.match(/[A-Za-z0-9][A-Za-z0-9./:+-]*|\s+|./gu) ?? [];
  const fits = (candidate: string) => font.widthOfTextAtSize(candidate, size) <= max;
  for (const token of tokens) {
    if (line && !fits(line + token)) {
      lines.push(line.trimEnd());
      line = "";
    }
    if (fits(token)) {
      line += token;
      continue;
    }
    for (const char of token) {
      if (line && !fits(line + char)) { lines.push(line.trimEnd()); line = ""; }
      line += char;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

/** Produce an offline, selectable PDF from the exact shipped version's changelog. */
export async function makeReleaseLog(version: string, changelog: string, fontBytes: Uint8Array) {
  const release = readVersionEntry(changelog, version);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fontBytes, { subset: false });
  pdf.setTitle("索拉里斯星·值班记录 " + version);
  pdf.setAuthor("FaroPDF");
  pdf.setSubject("本版本更新记录 / Release log");
  let page = pdf.addPage([595, 842]);
  let y = 744;
  // Keep three cover lines within the text column. Exceptionally long facts
  // continue below the divider, using the usual pagination rather than clipping.
  const introRows = dutyIntro(version, release).flatMap(line => wrap(line, font, 13, 330));
  const header = (cover: boolean) => {
    page.drawRectangle({ x: 0, y: 829, width: 595, height: 13, color: cobalt });
    page.drawText("FAROPDF / SOLARIS DUTY LOG", { x: 42, y: 789, size: 11, font, color: cobalt });
    page.drawText("版本 " + version + "   " + release.date, { x: 42, y: 765, size: 11, font, color: muted });
    if (cover) {
      for (const dot of oceanPlanetDots()) {
        page.drawCircle({ x: 453 + dot.x, y: 657 + dot.y, size: dot.size, color: cobalt, opacity: dot.opacity });
      }
      page.drawText("索拉里斯星", { x: 42, y: 684, size: 32, font, color: ink });
      page.drawText("值班记录", { x: 42, y: 636, size: 32, font, color: cobalt });
      introRows.slice(0, 3).forEach((row, index) => page.drawText(row, { x:42,y:612-index*18,size:13,font,color:muted }));
      page.drawLine({start:{x:42,y:563},end:{x:553,y:563},thickness:1,color:cobalt});
      y=536;
    } else y=730;
  };
  header(true);
  for (const row of introRows.slice(3)) {
    if (y < 65) { page = pdf.addPage([595,842]); header(false); }
    page.drawText(row, { x: 42, y, size: 13, font, color: muted });
    y -= 19;
  }
  if (introRows.length > 3) y -= 9;
  for (const line of release.lines) {
    const key = line.text.trim();
    const heading = line.kind === "section" && isDutySection(key) ? dutySectionTitles[key] : undefined;
    if (heading) {
      if (y < 90) { page = pdf.addPage([595,842]); header(false); }
      page.drawText(heading, { x: 42, y, size: 16, font, color: cobalt });
      y -= 26;
      continue;
    }
    const rows = wrap(line.text, font, 13, 499);
    for (const row of rows) {
      if (y < 65) { page = pdf.addPage([595,842]); header(false); }
      page.drawText(row, { x: 48, y, size: 13, font, color: ink });
      y -= 19;
    }
    y -= 9;
  }
  if (y < 180) { page = pdf.addPage([595,842]); header(false); }
  page.drawRectangle({x:42,y:y-103,width:511,height:115,color:rgb(.93,.95,1)});
  page.drawText("本班次阅读实验 · 本页可以直接操作", {x:58,y:y-11,size:15,font,color:cobalt});
  page.drawText("试着搜索「值班记录」，选中更新说明，再用高亮标记。", {x:58,y:y-39,size:12,font,color:ink});
  page.drawText("从设置的关于页可重新打开本期；原始文件保持独立。", {x:58,y:y-66,size:12,font,color:ink});
  for (const [index, sheet] of pdf.getPages().entries()) {
    sheet.drawLine({start:{x:42,y:42},end:{x:553,y:42},thickness:.5,color:muted});
    const footer = wrap(`索拉里斯星观测站 · 值班记录 · 第 ${release.episode} 期 / FaroPDF ${version}`, font, 9, 450);
    if (footer.length > 2) throw new Error("Release footer exceeds available space");
    footer.forEach((row, rowIndex) => sheet.drawText(row, {x:42,y:26-rowIndex*10,size:9,font,color:muted}));
    sheet.drawText(String(index+1)+" / "+pdf.getPageCount(),{x:505,y:26,size:9,font,color:cobalt});
  }
  return pdf.save();
}

export function releaseLogPlugin(): Plugin {
  let bytes: Promise<Uint8Array> | undefined;
  const load = () => bytes ??= makeReleaseLog(
    JSON.parse(readFileSync(resolve("package.json"), "utf8")).version,
    readFileSync(resolve("CHANGELOG.md"), "utf8"),
    readFileSync(resolve("assets/fonts/SourceHanSansSC-Regular.otf")),
  );
  return {
    name: "faropdf:release-log",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url?.split("?")[0] !== "/release-log.pdf") return next();
        try {
          response.setHeader("Content-Type", "application/pdf");
          response.end(await load());
        } catch { response.statusCode = 500; response.end("release log unavailable"); }
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "release-log.pdf", source: await load() });
    },
  };
}
