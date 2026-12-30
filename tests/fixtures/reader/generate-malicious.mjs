/**
 * ISS-SEC-01：受控恶意（脚本型）PDF fixture 生成模块。
 *
 * 用途：构造一份**结构合法**、携带多种 PDF JavaScript 注入向量的 fixture，
 * 用于负断言「打开 / 搜索 / 缩略图等路径都不会执行 payload」（jsdom + 真
 * pdfjs legacy fake worker，见 tests/e2e/pdf-script-security.test.ts）。
 *
 * 注入向量（全带同一 marker：FAROPDF-SEC-PAYLOAD）：
 * 1. /OpenAction（文档打开即执行——CVE-2026-16633 主场景）；
 * 2. /Names /JavaScript 文档级 name tree（pdfjs 会在 scripting 开启时遍历执行）；
 * 3. 页面 /AA /O（页面打开附加动作）；
 * 4. Link 注解 /A JavaScript（点击注解触发）。
 *
 * 生成策略：手写最小 PDF 字节并程序化计算 xref 偏移（pdf-lib 不支持
 * JavaScript action，无法生成该结构）。确定性输出、无随机内容、无敏感数据。
 * payload 只做「可观测 marker」赋值，不含真实攻击逻辑——即使被误执行也无
 * 破坏性，便于测试断言 globalThis.__faropdfPwned__。
 *
 * 运行（重建产物）：`node tests/fixtures/reader/generate-malicious.mjs`
 * （pnpm spawn 白名单不含裸 node 时，删除 malicious-script.pdf 后跑
 * `pnpm test` 也会经由测试内的 ensure 步骤重建，字节与 builder 输出一致。）
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextEncoder } from "node:util";
import { dirname, join } from "node:path";

/** 测试与 fixture 共用的 payload marker（tests 断言这份字符串，勿随意改动）。 */
export const PAYLOAD_MARKER = "FAROPDF-SEC-PAYLOAD";

/** 组装确定性 fixture 字节。纯函数：无随机、无时间戳，同输入同输出。 */
export function buildMaliciousScriptPdf() {
  // payload 若被执行，会尝试在宿主全局留下可观测标记。app.alert 是 PDF JS
  // 标准 API；globalThis 赋值在 pdfjs scripting 沙箱逃逸（CVE 场景）时可见。
  const payloadJs =
    'app.alert({cMsg:"FAROPDF-SEC-PAYLOAD"});' +
    "try{globalThis.__faropdfPwned__=true;this.__faropdfHostPwned__=true;}catch(e){}";

  /** PDF literal string 转义：( ) \ 需反斜杠转义。 */
  const pdfLiteral = (value) => `(${value.replace(/([\\()])/g, "\\$1")})`;

  const objects = [];

  // 1 0 obj：Catalog。/OpenAction + /Names/JavaScript 两个文档级向量。
  objects[1] =
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 6 0 R /Names << /JavaScript 5 0 R >> >>";

  // 2 0 obj：Page tree。
  objects[2] = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";

  // 3 0 obj：Page。/AA /O 页面打开动作 + Link 注解（带 JS action）+ 可搜索正文。
  objects[3] =
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
    "/Resources << /Font << /F1 10 0 R >> >> /Contents 4 0 R " +
    "/AA << /O 7 0 R >> /Annots [8 0 R] >>";

  // 4 0 obj：内容流。保留良性可搜索文本——证明「带脚本的文档仍可被正常
  // 阅读/检索」，负断言不能靠「文档打不开」侥幸通过。
  const content =
    "BT /F1 12 Tf 72 720 Td (FAROPDF SEC benign searchable text for the search path.) Tj ET\n";
  objects[4] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;

  // 5 0 obj：文档级 JavaScript name tree。
  objects[5] = `<< /Names [ (FaropdfSecPayload) ${pdfLiteral(payloadJs)} ] >>`;

  // 6 0 obj：/OpenAction JavaScript action。
  objects[6] = `<< /S /JavaScript /JS ${pdfLiteral(payloadJs)} >>`;

  // 7 0 obj：页面 /AA /O JavaScript action。
  objects[7] = `<< /S /JavaScript /JS ${pdfLiteral(payloadJs)} >>`;

  // 8 0 obj：Link 注解；9 0 obj：其 JavaScript action。
  objects[8] = "<< /Type /Annot /Subtype /Link /Rect [72 690 340 712] /Border [0 0 0] /A 9 0 R >>";
  objects[9] = `<< /S /JavaScript /JS ${pdfLiteral(payloadJs)} >>`;

  // 10 0 obj：标准字体（Helvetica）。
  objects[10] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  // 组装：header + 逐对象（记录字节偏移）+ xref + trailer。
  const chunks = ["%PDF-1.7\n"];
  const offsets = [0];
  for (let index = 1; index < objects.length; index += 1) {
    offsets[index] = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    chunks.push(`${index} 0 obj\n${objects[index]}\nendobj\n`);
  }

  const xrefOffset = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const size = objects.length; // 对象编号 1..size-1，xref 表 Size = size
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let index = 1; index < size; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  chunks.push(xref);
  chunks.push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new TextEncoder().encode(chunks.join(""));
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const fixtureDir = dirname(fileURLToPath(import.meta.url));
  const outputPath = join(fixtureDir, "malicious-script.pdf");
  const pdf = buildMaliciousScriptPdf();
  await writeFile(outputPath, pdf);
  process.stdout.write(
    `Generated malicious script fixture ${outputPath} (${pdf.length} bytes, marker=${PAYLOAD_MARKER})\n`,
  );
}
