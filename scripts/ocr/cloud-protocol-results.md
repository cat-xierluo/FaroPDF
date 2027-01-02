# ISS-UX-22 / #137 联网 OCR 协议验证回填模板

仅记录工具输出中的模式、日期、provider、场景、结构化状态、HTTP 状态及临时文件清理结果。不要粘贴 endpoint、凭证、响应正文、PDF、文件路径或进程信息。本表是空白模板，不是已验收记录。

| 模式 | 日期（UTC） | Provider | 场景 | 状态 | HTTP | 清理 |
| --- | --- | --- | --- | --- | --- | --- |
| LOOPBACK_FIXTURE | — | paddleocr | success | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | paddleocr | invalid_key | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | paddleocr | timeout | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | paddleocr | cancel | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | paddleocr | response_limit | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | mineru | success | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | mineru | invalid_key | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | mineru | timeout | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | mineru | cancel | NOT_RUN | — | — |
| LOOPBACK_FIXTURE | — | mineru | response_limit | NOT_RUN | — | — |
| OWNER_AUTHORIZED_SUCCESS | — | paddleocr | success | NOT_VERIFIED | — | — |
| OWNER_AUTHORIZED_SUCCESS | — | mineru | success | NOT_VERIFIED | — | — |

真实服务仅待用户本人授权执行合成小 PDF 成功路径。每个 provider 的真实成功记录单独回填 `docs/DECISIONS.md`；禁止将本机 fixture 的 PDF_OK 作为真实 provider 证据。若失败，先核对所配置网关是否实现 FaroPDF 的现有协议；不要改路径重试或擅自发送凭证。大文件、实际 OCR 精度、原页图像视觉一致性、应用内上传确认、系统 WebView 与真实 provider 异常路径仍独立待验。
