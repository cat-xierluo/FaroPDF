# reader 夹具

ISS-NEW-M M5 异常态闭环用到的 PDF 阅读器夹具。

## corrupt.pdf

故意截断的 PDF，用于复现 PDF.js `InvalidPDFException` 加载失败路径（损坏 PDF →
reader 错误态 → 中文错误卡片 + 重新选择文件入口）。

生成方式：先用 pdf-lib 生成合法小体积 PDF，再截断尾部（丢弃 xref / trailer）。

重新生成：

```bash
node tests/fixtures/reader/generate-corrupt.mjs
```

程序化生成、无敏感数据，产物入仓供 CI / 实机验证使用（与 `tests/fixtures/forms/`
约定一致）。

## encrypted.pdf

用户密码为 `test123` 的 256-bit 加密 PDF，用于复现 PDF.js `PasswordException`
加载路径（加密 PDF → reader 提示输入密码 → 输对打开 / 输错重试 / 取消）。

- 无密码加载：`PasswordException code=1`（NEED_PASSWORD）
- 错误密码：`PasswordException code=2`（INCORRECT_PASSWORD）
- 密码 `test123`：加载成功

生成方式：pdf-lib 生成明文 + 系统 `qpdf` 加密（generate-time 工具，不进 runtime
依赖）。密码常量 `ENCRYPTED_FIXTURE_PASSWORD` 从 `generate-encrypted.mjs` 导出。

重新生成（需本机 `brew install qpdf`）：

```bash
node tests/fixtures/reader/generate-encrypted.mjs
```

## malicious-script.pdf

ISS-SEC-01 受控恶意（脚本型）fixture：结构合法、可被 PDF.js 正常打开检索，
但携带四类 PDF JavaScript 注入向量（全部指向同一无破坏性 marker payload）：

1. `/OpenAction`（文档打开即执行——CVE-2026-16633 主场景）
2. `/Names /JavaScript` 文档级 name tree
3. 页面 `/AA /O` 打开附加动作
4. Link 注解 `/A` JavaScript action

payload 只做可观测标记（`globalThis.__faropdfPwned__` / `FAROPDF-SEC-PAYLOAD`），
即使被误执行也无破坏性。消费方：`tests/e2e/pdf-script-security.test.ts`
（负断言打开 / 搜索 / 缩略图路径不执行 payload）。

生成方式：`generate-malicious.mjs` 手写最小 PDF 字节 + 程序化 xref 偏移
（pdf-lib 不支持 JavaScript action），确定性输出。

重新生成：

```bash
node tests/fixtures/reader/generate-malicious.mjs
```

（spawn 白名单不含裸 node 的环境：删除产物后跑 `pnpm test` 会经测试内
ensure 步骤重建，且测试断言产物与 builder 输出逐字节一致。）

## continuous-5p.pdf / continuous-20p.pdf

ISS-RDR-01 连续阅读虚拟化验收 fixture：A4 595×842pt、带真实文字层、
每页中央大号 `PAGE NN` 唯一可检索 token（搜索跳页验收把激活命中钉到指定页）、
页脚 `Continuous Scroll Fixture · Page N of N`。

- 100% UI 缩放（×1.728 固定倍率）页高 ≈1455px > 视口，重现任务卡根因
  「intersectionRatio ≥ 0.5 结构性不可达」的高倍缩放几何；
- 消费方：`tests/e2e/continuous-scroll.test.ts`（几何集成断言，缺失时经
  builder 现场重建）与 `scripts/verify-continuous-scroll.mjs`
  （production preview Playwright 滚动 / 跳页断言）。

重新生成：

```bash
node tests/fixtures/reader/generate-continuous.mjs
```
