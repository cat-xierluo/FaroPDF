# error-pdfs —— 错误恢复验收 fixture（CORE-01 弹药卡）

供 `tests/e2e/error-recovery.test.ts` 运行时生成三类错误 PDF（**产物不入仓**，
`os.tmpdir` + `mkdtemp`，与 `tests/fixtures/reader/generate-continuous.mjs` 的
运行时模式一致）。生成入口：

```ts
import { buildErrorFixtures, FIXTURE_PASSWORD } from "./build-error-fixtures.mjs";
const fixtures = await buildErrorFixtures(tmpDir);
```

| 产物 | 类别 | 构造方式 | 预期产品行为（现有合同） |
|---|---|---|---|
| `encrypted-user-password.pdf` | 加密 PDF（user password） | 复制 `tests/fixtures/reader/encrypted.pdf` 入仓产物（pdf-lib 明文 + 系统 qpdf AES-256；**既有基建**，pdf-lib 本身不支持加密）；密码 = `FIXTURE_PASSWORD`（与 `reader/generate-encrypted.mjs` 的 `ENCRYPTED_FIXTURE_PASSWORD` 一致） | 打开 → 密码提示态；错密码可重试；对密码正常打开；取消 → 可恢复错误屏 |
| `truncated.pdf` | 截断损坏 PDF | pdf-lib 生成合法 3 页 PDF 后取**前半字节**（丢 xref / trailer / %%EOF），同 `reader/generate-corrupt.mjs` 策略 | `InvalidPDFException` → 错误屏「PDF 解析失败，文件可能已损坏或不是有效 PDF。」 |
| `fake.pdf` | 伪 PDF | `.pdf` 扩展名 + 纯文本内容 | 同上（非 PDF 结构报 corrupt 错误，不崩溃） |
| `empty.pdf` | 空文件 | 0 字节 | 同上 |

注意：**不要 import `tests/fixtures/reader/generate-encrypted.mjs` 取密码常量**——
它是带顶层副作用的生成脚本（pdf-lib 生成 + qpdf 加密 + `process.exit`），import
会在测试进程里直接执行并杀掉 worker；密码以本目录 `FIXTURE_PASSWORD` 为准并保持同步。
