import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { Plugin } from "vite";

const cobalt = rgb(.10, .25, .82), ink = rgb(.06, .14, .25), muted = rgb(.32, .39, .48);

export function readVersionEntry(changelog: string, version: string): { date: string; lines: string[] } {
  const lines = changelog.split(/\r?\n/);
  const at = lines.findIndex(line => line.startsWith("## [" + version + "]"));
  if (at < 0) throw new Error("Missing version entry in CHANGELOG: " + version);
  const end = lines.findIndex((line, index) => index > at && /^##\s+/.test(line));
  return { date: lines[at].split("] - ")[1] ?? "", lines: lines.slice(at + 1, end < 0 ? undefined : end)
    .filter(line => /^\s*[-*] |^### /.test(line)).map(line => line.replace(/^\s*[-*] /, "").replace(/^### /, "").replace(/\*\*|\x60/g, "")) };
}

function wrap(text: string, font: PDFFont, size: number, max: number) {
  const lines: string[] = [];
  let line = "";
  // Keep Latin words and version numbers whole; CJK text still breaks per character.
  const tokens = text.match(/[A-Za-z0-9][A-Za-z0-9./:+\-]*|\s+|./gu) ?? [];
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
  const header = (cover: boolean) => {
    page.drawRectangle({ x: 0, y: 829, width: 595, height: 13, color: cobalt });
    page.drawText("FAROPDF / SOLARIS DUTY LOG", { x: 42, y: 789, size: 11, font, color: cobalt });
    page.drawText("版本 " + version + "   " + release.date, { x: 42, y: 765, size: 11, font, color: muted });
    if (cover) {
      // Original stippled planet with an orbit and a beacon. No third-party artwork.
      for (let iy = -23; iy <= 23; iy++) for (let ix = -23; ix <= 23; ix++) {
        if (ix * ix + iy * iy > 492) continue;
        const wave = Math.sin(ix * .55 + iy * .4) + Math.cos(iy * .48);
        page.drawCircle({ x: 453 + ix * 3.15, y: 657 + iy * 3.15, size: wave > .6 ? 1.2 : .62,
          color: cobalt, opacity: wave > .6 ? .9 : .45 });
      }
      for (let j = 0; j < 70; j++) {
        const t = j * Math.PI * 2 / 70;
        page.drawCircle({x:453+94*Math.cos(t),y:657+28*Math.sin(t),size:1.05,color:cobalt,opacity:.65});
      }
      page.drawText("索拉里斯星", { x: 42, y: 684, size: 32, font, color: ink });
      page.drawText("值班记录", { x: 42, y: 636, size: 32, font, color: cobalt });
      page.drawText("本次更新 · 版本实况", { x:42,y:586,size:13,font,color:muted });
      page.drawLine({start:{x:42,y:563},end:{x:553,y:563},thickness:1,color:cobalt});
      y=536;
    } else y=730;
  };
  header(true);
  for (const line of release.lines) {
    const sections: Record<string, string> = { Added: "新增", Changed: "调整", Fixed: "修复", Security: "安全" };
    const heading = sections[line];
    if (heading) {
      if (y < 90) { page = pdf.addPage([595,842]); header(false); }
      page.drawText(heading, { x: 42, y, size: 16, font, color: cobalt });
      y -= 26;
      continue;
    }
    const rows = wrap(line, font, 13, 499);
    for (const row of rows) {
      if (y < 65) { page = pdf.addPage([595,842]); header(false); }
      page.drawText(row, { x: 48, y, size: 13, font, color: ink });
      y -= 19;
    }
    y -= 9;
  }
  if (y < 180) { page = pdf.addPage([595,842]); header(false); }
  page.drawRectangle({x:42,y:y-103,width:511,height:115,color:rgb(.93,.95,1)});
  page.drawText("阅读实验 · 本页可以直接操作", {x:58,y:y-11,size:15,font,color:cobalt});
  page.drawText("试着搜索「值班记录」，选中更新说明，再用高亮标记。", {x:58,y:y-39,size:12,font,color:ink});
  page.drawText("从设置的关于页可重新打开本期；原始文件保持独立。", {x:58,y:y-66,size:12,font,color:ink});
  for (const [index, sheet] of pdf.getPages().entries()) {
    sheet.drawLine({start:{x:42,y:42},end:{x:553,y:42},thickness:.5,color:muted});
    sheet.drawText("索拉里斯星观测站 · FaroPDF / " + version, {x:42,y:26,size:9,font,color:muted});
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
