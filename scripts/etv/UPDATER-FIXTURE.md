# ISS-UX-18 / #133 升级验证证据约定（仅合成预演）

本文件和 `updater-fixture-report.mjs` 是 #133 的前置验收资产，不是可运行的原生升级宿主。当前脚本只在自己创建的临时目录内处理固定的无业务含义字节，不运行 FaroPDF、不访问网络、不读取真实设置/批注、不生成或使用签名密钥，也不模拟成真实 app 更新成功。任何报告的 `nativeETV` 都是 `NOT_VERIFIED`。ISS-UX-18 仍为未完成。

## 合成预演

```sh
node --test scripts/etv/updater-fixture-report.test.mjs
node scripts/etv/updater-fixture-report.mjs success
node scripts/etv/updater-fixture-report.mjs signature-mismatch
node scripts/etv/updater-fixture-report.mjs download-interrupted
node scripts/etv/updater-fixture-report.mjs prepare-failed
```

每次只输出一行 JSON：固定阶段顺序、合成下载大小和 SHA-256、前后标记文件/设置/批注 SHA-256。退出码 `0` 意味这一份 **合成证据契约** 成立（包括预期失败场景），不是实际升级成功；`1` 表示预演失败，`2` 表示参数不受支持。签名、prepare 状态明确为 `mock-*`，重启仅是标记，不是进程。失败场景未发生替换，因此只记录旧标记留存，不宣称执行过回退。脚本不接受安装位置、数据根、URL 或密钥参数。临时根由脚本独占创建并清理；POSIX 检查目录属主与仅所有者权限，Windows 不声称已核验 ACL。合成设置与批注不是 FaroPDF 数据格式迁移测试。

## 真实验证宿主的前置门禁（尚无可运行宿主）

1. 仅在无生产数据/账户的隔离 macOS 验收机或一次性 VM 内，确认没有共享真实 HOME、生产 Keychain、生产安装包或 `/Applications` 写入权；终止时只清理本次创建的目录和进程。不能仅靠设置环境变量 `HOME` 达到上述隔离。当前主线的 `FAROPDF_AUDIT_DIR` 仅在 TASKS 中出现，不是已落地的数据根重定向接口；实际设置、队列使用 Tauri `app_config_dir`，OCR 模块使用 `app_data_dir`，还需核验 WebView 持久化和文档邻近 sidecar 的实际归属。无法证明隔离则停止，不以真实用户 `.app` 代替。
2. 使用相同目标架构、同一专用测试 bundle 标识、两个有明确版本及构建源码摘要的 fixture 产物，且只运行在专用安装目录。旧/新均为验证构建，不修改生产 `src-tauri/tauri.conf.json`、发布公钥、能力范围或协议。测试签名材料仅由隔离宿主临时生成并保管，报告不含实际密钥或签名原文；不读取或复用发布私钥。`build-dogfood-app.mjs` 的无签名体验包不是 updater 验收产物。
3. 本地受控服务仅提供这组 fixture 的清单及固定候选包，记录匿名请求阶段、字节及摘要。当前 Tauri 文档要求生产更新端点使用 TLS（[Tauri updater 文档](https://v2.tauri.app/plugin/updater/)）；实际验收须使用独立宿主内预置可信的 fixture HTTPS，不关闭 TLS 或签名验证，不修改用户系统信任设置，不访问公开 release/生产端点。若本机 HTTP fixture 与锁定插件的安全前置不兼容，标记 BLOCKED，不能裁掉门禁。锁定插件为 `tauri-plugin-updater 2.10.1`，后续实际验收应以该版本的源码/API 能力为准。
4. 建立仅含人工生成测试 PDF、设置、批注、书签和会话的已知基线，记录安装与数据路径归属、旧版/候选二进制 SHA-256、整个 bundle 的文件清单、原数据摘要。所有场景使用各自新建的环境，不把成功场景的数据直接带到下一个失败场景。不使用真实材料，也不记录完整个人路径、账户或秘密。若数据有正常版本迁移，逐项记录并与 ISSUE 的字节级保存要求核对；不可默默把变化视为通过。

## 原生阶段证据（期待，未执行）

| 阶段 | 实际证据要求 | 未观测时 |
| --- | --- | --- |
| 检查 | 实际 About 的可用新版本状态、独立 fixture 版本与构建标识，记录仅连接受控端点 | `NOT_VERIFIED` |
| 下载 | 完整或中断字节数、已获取包摘要、与 fixture 候选 SHA-256 比对；区分服务端发送和客户端实际接收 | `NOT_VERIFIED` |
| 验签 | 实际锁定版本 updater 的验签结果及 fixture 产物对应关系；不能以下载摘要或独立签名检查代替应用内验签 | `NOT_VERIFIED` |
| prepare/备份 | 实际测试宿主记录的 prepare 阶段、旧 bundle 与数据独立备份摘要、所有进程/路径归属 | `NOT_VERIFIED` |
| 替换 | 只观察隔离安装目录，替换后的实际 bundle 与候选二进制摘要一致；记录退出/辅助进程状态 | `NOT_VERIFIED` |
| 重启 | 证明原进程退出并从隔离目录启动了新进程，实际显示版本正确；当前 About 只提示重启，并不证明发生重启 | `NOT_VERIFIED` |
| 数据与恢复 | 替换前、替换后启动前、重启后三个时间点分别比较设置、批注及原 PDF/sidecar 摘要，检查实际读取；失败后核对旧 bundle 和数据可恢复，并实际打开旧版本 | `NOT_VERIFIED` |

成功场景需要整链路真实证据，不能以 UI 显示「更新已下载」或退出码 0 代替。签名不匹配、下载中断、prepare 失败分别用隔离 fixture 复测：故障发生时界面应明确反馈，旧 bundle 与数据应完整保留或可恢复，发生实际替换才有可能验证回退。每次记录重试次数及阶段；当前 `src/shared/update/updateService.ts` 最多尝试两次，并将错误归一为 fallback，不能仅凭其文本判断真实失败阶段。`update_fallback.rs` 的分类也不是原生替换或回退证据。

当前 `createTauriUpdateClient` 使用组合的 `downloadAndInstall`，进度事件只能代表下载进度，未暴露独立 prepare、备份、签名或最终恢复的阶段回执。后续须在隔离测试宿主中获得真实、可归属的观察证据；在锁定插件 API 不提供证据时保留 `NOT_VERIFIED`，不通过猜测、伪造事件或改动生产安全边界补齐。如果实际发现产品缺陷，另开针对性修复并跑相应 Rust/前端与原生门禁。

当前云端只具有 Linux 合成预演条件，没有可安全使用的 macOS 原生 app 产物组合、fixture TLS 信任环境、原生验签/prepare 阶段可观测宿主。不得宣称 #133 完成，也不得从此脚本生成公开 release 或更新真实应用。
