# Apple Vision OCR：原生合成探针与坐标契约（#146）

此目录是未接入生产的分阶段证据素材；没有新 provider、设置入口、应用二进制、锁文件、联网识别或真实业务 PDF。合成几何测试与下面的原生图片探针、合成 PDF 验收器和已知 Unicode 文字层正控相互独立。实际 Vision 到 PDF 的连接、应用队列和取消仍为 **NOT_VERIFIED**。不得据此开启 Vision 或更改 RapidOCR 默认值。

## 可重复验收

```sh
node --test scripts/etv/vision-geometry-contract.test.mjs
```

坐标测试以合成的有效 CropBox、实际位图大小及 PDF→位图仿射变换作为输入，覆盖 0/90/180/270 度、非零或负起点、空白边、文字与置信度原样保留，以及不支持的坐标拒绝；另有 960 组合向量。它们是几何契约的参考实现，并非 Apple/Quartz 实际渲染证据。

在**独立 macOS 测试运行器**上另行执行以下命令；不在用户应用/工作树内安装编译器或运行原始文档。运行器应具备 Apple SDK；此处的工具只用于构建测试二进制，并非未来用户运行依赖。分别记录 Intel、Apple Silicon 的真实输出、操作系统与架构；无运行器时明确 HOLD。 专用 GitHub Actions 工作流 `.github/workflows/vision-native-probe.yml` 仅在此探针及自身配置变化时运行，使用标准 `macos-15`（arm64）与 `macos-15-intel`（x86_64）运行器，检查实际架构与退出码，超时 10 分钟，不上传产物。运行日志中的实际结果决定是否通过；工作流存在不等于原生验收通过，也不能替代 macOS 13 或应用端真机验收。运行时只在内存生成两幅固定虚构文字图像，拒绝任意命令行参数，不访问账户、文件输入或外部 URL。

```sh
set -eu
probe_dir=$(mktemp -d)
trap 'rm -rf "$probe_dir"' EXIT
uname -m
xcrun --sdk macosx swiftc \
  scripts/etv/vision-native-probe/Recognition.swift \
  scripts/etv/vision-native-probe/main.swift \
  -framework Vision -framework CoreGraphics -framework CoreText \
  -o "$probe_dir/vision-probe"
"$probe_dir/vision-probe"
```

原生 probe 只在英文与简体中文合成文字均完整识别、归一化坐标处于预期区域、无效语言被拒绝时返回 `PASS_IMAGE_ONLY`（退出 0）；系统不支持、识别不符或异常时 HOLD（退出 1）。参数不符合要求退出 2。 [已完成的双架构 CI](https://github.com/cat-xierluo/FaroPDF/actions/runs/53251596636) 记录 macOS 15.8.3、Xcode 16.4、Vision revision 3，arm64/x86_64 均实际返回 `PASS_IMAGE_ONLY`，中英文均通过且非法语言被拒绝；不是混合语言页面或较旧系统的证据。任何 JSON 仍将 `pdfTextLayer` 与 `appIntegration` 标记为 `NOT_VERIFIED`。此验证不涉及 PDF 文件、进程取消、应用签名和产品可用性。不要把较新系统的语言表推广到较老版本。

## SDK 与原生边界

- Apple [Recognizing Text in Images](https://developer.apple.com/documentation/vision/recognizing-text-in-images)：Vision 文字识别在设备上执行；识别语言受识别级别和 API revision 影响。[VNRecognizeTextRequest](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) 自 macOS 10.15 可用；[实例语言查询](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/supportedrecognitionlanguages%28%29) 自 macOS 12 可用，旧系统用 [级别/revision 查询](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/supportedrecognitionlanguages%28for%3Arevision%3A%29)。这些是 SDK API availability，不是产品已支持的最低系统版本，实际构建目标和运行条件须另验。
- [Vision](https://developer.apple.com/documentation/vision) 的位图归一化坐标以左下为原点。[文字候选的范围 bounding box](https://developer.apple.com/documentation/vision/vnrecognizedtext/boundingbox%28for%3A%29) 在准确模式可能是词/行片段而非逐字精确框；不能臆造逐字位置。此探针用 observation 矩形，倾斜文字的准确四角、阅读顺序及文字基线必须另验。
- [CGPDFPageGetDrawingTransform](https://developer.apple.com/documentation/coregraphics/cgpdfpage/getdrawingtransform%28_%3Arect%3Arotate%3Apreserveaspectratio%3A%29) 及 [Quartz PDF 指南](https://developer.apple.com/library/archive/documentation/GraphicsImaging/Conceptual/drawingwithquartz2d/dq_pdf/dq_pdf.html) 描述盒子到目标矩形的仿射变换。实际实现须取生效的 CropBox 与 MediaBox 交集、现有 `/Rotate`、位图真实大小及已应用的完整 CTM；渲染后的像素方向须与 Vision `.up` 一致。不能仅用 PDF 页宽/页高或再次应用旋转。参考契约按位图 BL/BR/TR/TL 顺序逆变换四点，保留阅读方向，拒绝非法、裁切、镜像或未知角度；用于识别的图像不可作为输出 PDF 页面替换物。
- [VNRequest.cancel](https://developer.apple.com/documentation/vision/vnrequest/cancel%28%29) 提供请求取消接口，不代表本探针证明取消时限。实际应用仍需可终止的进程/任务边界、晚到结果丢弃及无覆盖发布。

## 接入所需的独立边界（当前未实现）

当前 `src-tauri/src/ocr_dispatch.rs` 仅有 RapidOCR（Python）和联网 provider；`src-tauri/src/lib.rs` 的 `start_ocr_job` 当前无条件尝试解析 Python runtime，`run_ocr_job` 通过队列锁决定取消与 `OcrStagedResult::publish`（`persist_noclobber`）的先后。`src-tauri/src/ocr_text_extract.rs` 调用本机 `pdftotext` 做质量提取，工具缺失时当前只报告抽查不可用。Vision 本身不依赖 Python 或模型安装，但这是完整无额外运行依赖的另一个真实验收缺口。

建议第一版使用**随应用构建、签名并打包的 macOS 专用 Swift/Objective-C helper**，调用系统 Vision/CoreGraphics，仅返回逐页文字、置信度、真实归一化框和实际渲染变换，由 Rust（已有 `lopdf`）负责输出。编译时才需 SDK；用户运行只调用固定应用包内二进制，不找 PATH、不执行 runtime `swift`/`xcodebuild`、不下载模型，不使用 shell 或第三方端点。签名/公证、应用包路径、子进程取消、协议长度/页数/像素/内存上限、私有临时文件清理均须在接入时验证。其他平台以目标条件编译明确不可用，不链接系统 Vision；此阶段没有更改 Cargo 或 Tauri 配置。

新 provider 必须有独立 ID 和显式选择，能力查询以实际系统/级别/revision/语言为准；低版本或不支持语言时拒绝开始，既不进入 RapidOCR 模块安装，也不回退或上传。保存/加载旧设置、现有云端逐次同意、凭证逻辑及默认 `rapidocr` 均不变。识别页范围在派发前以真实页数验证，并只处理选中页；含既有可提取文字的页明确跳过，不叠加重复层；表单、注释、加密、数字签名、复杂字体映射或其他未支持的情形不得静默降级。

PDF 输出应在原文档对象结构中仅为目标页新增独立不可见文字内容流（渲染模式 3），为其选择不冲突的页面资源名，保持原有内容流、资源、页面顺序/盒子/旋转和非目标页；继承资源必须正确复制/解析。以嵌入授权字形的 Unicode CID 字体、字形宽度和 ToUnicode 映射处理中文、英文、标点和补充平面字符；不能把 UTF-8 直接放进 `Tj` 当作可检索字形，不能用白色文字掩盖页面。合成 PDF 必须通过 PDF.js 与另一独立提取器的实际选择/搜索与读回，比较文字顺序、页码、边界、原始页面视觉，并明确字体授权/嵌入限制。不能先做新页面位图或破坏原内容，只新增文字层。

未来接入须复用现有 staged PDF/no-clobber 和取消原子边界，并增加实际页数/选择范围/Unicode 内容校验，不将解析成功或 OCR 识别成功作为发布充分条件。质量提取须评估可随应用运行的原生/已有 PDF 提取路径，不能以 probe 成功替代真实 PDF 验证；无 `pdftotext` 的场景必须如实显示，不依赖其安装来成功识别。原生验收至少需中英扫描、旋转与非零 CropBox、既有文本/仅部分范围、损坏输入、取消时旧输出与源文件哈希不变、并发目标已存在拒绝、无网络与无 Python/ONNX 环境、Intel/Apple Silicon 以及低版本不可用提示。仅真实验收后才考虑开放实际 provider 或调整默认值。

## 第二阶段：可搜索双层 PDF 的独立合成验收夹具（未运行实际 OCR）

在已具备 PyMuPDF 的测试环境运行；此 Python **仅用于独立验收**，不属于 Apple Vision 用户运行依赖。测试器不获取文件参数、不读取真实 PDF，也不执行实际 OCR 或应用。所有 PDF 在每项测试自有的临时目录生成并清理；不会把生成文件入仓。

```sh
PYTHONDONTWRITEBYTECODE=1 python -m unittest discover \
  -s scripts/etv/vision-native-probe -p 'test_pdf_fixture.py' -v
```

`pdf_fixture.py` 先在内存绘制单独的中英文标记并栅格化为像素，生成两个**无文字层**扫描页：A 是未裁切、未旋转的对照页，B 是非正方形 `(430×630)` MediaBox、偏置 CropBox `(47,63,347,563)`（PyMuPDF 未旋转顶左坐标表达）以及 PDF `/Rotate 90`，显示尺寸 `500×300`。B 中中文标记 `合成证据乙` 位于显示左上，英文 `BRAVO 4827` 位于显示右下；A 使用独立标记。生成后两页的实际显示像素须与独立正向绘制的位图完全一致，以排除生成时反向或错角。

未来原生 runner 应在独立 `TemporaryDirectory` 中调用 `create_fixture(Path(directory))`，把 `fixture.source` 作为**只读合成输入**，请求仅第 2 页，使用 `fixture.candidate` 作为尚不存在的输出路径，等待真实 OCR 及应用队列完成后调用 `assert_b_only_candidate(fixture)`。验收器用独立 PDF 阅读器执行：

- 源 PDF 无任何标记文本，原件 SHA-256 在整个验收期间不变；输出不得与源文件别名相同。
- 两页顺序、MediaBox、CropBox、显示盒、旋转和 144 DPI RGB 像素哈希均保持相同（同一渲染器、同一 DPI；不声称对所有 DPI/阅读器均相等）。
- A 无新增文字；B 仅包含两个预定字面标记，各一次；B 两个搜索框经 PyMuPDF `page.rotation_matrix` 转至显示坐标，与独立预先编写的对应区域至少重合搜索框面积的 80%，不能与对角区域重合；该检查不使用 Vision 的坐标变换参考实现。
- 手工写入的正确不可见层仅作为 oracle 正控；另有缺少/重复文字、错角、未选中页新增文字、可见层与像素变化、页框/旋转/页数改变、原件改变或硬链接别名的反控。它们验证验收器可拒绝这些特定缺陷，不表明真实 Vision 输出已合格。

另一个独立正控针对请求全部两页：使用各自临时目录中的同一合成输入，调用 `assert_all_pages_candidate(fixture)`。A 与 B 必须各自包含两枚独立标记，且保持上述原件、页面框、旋转与像素不变；A 缺失、重复、错角均拒绝。仅 B 输出不得通过全页验收，全页输出亦不得通过仅 B 验收。

本阶段仅在现有 Linux PyMuPDF 环境验证已知合成正控与反控；实际 Vision 识别、双层 PDF 生成、原生传输与队列取消、PDF.js 和其他独立阅读器的真实交叉验收仍为 **NOT_VERIFIED**。


## 第三阶段：已知不可见 Unicode 文字层的双阅读器正控

仅使用已有的测试环境（PyMuPDF、FontTools、Node 与 PDF.js），不加入应用运行依赖，不以此替代实际 Vision 输出。以下只运行固定合成 PDF；缺少测试阅读器时失败，不假装通过。

```sh
PYTHONDONTWRITEBYTECODE=1 python -m unittest discover \
  -s scripts/etv/vision-native-probe -p 'test_pdf_unicode_layer_proof.py'
```

已知 B 页正控采用仓库现有 SIL OFL 1.1 Source Han CFF 字体原始字节，明确字符码到 CID 和 ToUnicode 映射，克隆 B 页资源、追加 `3 Tr` 不可见文字内容流。实测 PyMuPDF 1.26.6、FontTools 4.61.1 和 PDF.js 5.6.205（非产品锁定版本）5/5 通过：中英各标记一次、PDF.js 文本项及显示坐标正确，原始选页外文字、源字节、原始内容流/图片/资源记录及 144 DPI 两页像素保持不变。未知字形拒绝，合成调用者独占创建，不代表应用发布/取消门禁。

**生产 HOLD：** 完整字体嵌入正控使约 24 KB 合成输入增至约 13.8 MB，PDF.js 出现首字形重复相关处理警告。该正控只验证特定直接资源、平衡内容流、已知水平标记，不是通用文件处理器。仍需经许可的紧凑字体处理、真实 PDF.js 搜索/选择界面、产品锁定阅读器、实际 Vision 输出到 PDF 的贯通，以及继承资源/一般坐标、实际应用退出/取消和发布保护的验收。保留异常日志，不降低断言。

## 第四阶段：紧凑字体子集合成正控

同一测试命令增加紧凑路径，保留完整字体正控及其警告日志。仅在内存构建固定合成文字所需的 CID CFF 子集，保留每个源字符 CID/字宽和字体许可元数据，子集名称独立；原始仓库字体未改变，不写入或分发单独修改字体文件。

作者与独立复核在已有 PyMuPDF 1.26.6、FontTools 4.61.1 和项目锁定 PDF.js 6.2.108 上实际执行：完整文字层证明 11/11、独立紧凑路径 6/6、邻接 PDF 验收器 19/19。紧凑子集为 4,468 字节，合成源 24,262 字节、紧凑输出 29,549 字节（完整字体正控 13,760,245 字节）；紧凑路径未产生阅读器警告。验证原件、原始流与资源、固定 DPI 像素、文字精确映射及位置、未知字形拒绝和独占创建。

这是固定两页、已知词汇的合成可行性证据，不是通用字体子集策略或完整原生 OCR。生产 Rust 接入、真实 Vision 结果、更多字形与文件结构、实际 PDF.js 搜索/选取界面、应用队列/取消与无覆盖发布仍为 NOT_VERIFIED。


## 第五阶段：原生合成 PDF 输入、选页和识别坐标

独立探针仅在内存生成两页中英文扫描图像 PDF；A 为未旋转对照，B 为非零偏置 CropBox 与 90° 旋转，唯一选择和调用识别的是 B。使用 CoreGraphics 实际绘制尺寸及变换，核对独立标记区域、像素方向、完整坐标逆变换和 Vision 文字及位置。无真实用户输入、文件输出或联网识别。现有专用双架构标准 macOS CI 在图片探针之后单独编译执行，返回 `PASS_NATIVE_PDF_RECOGNITION_ONLY` 才算通过，额外参数必须拒绝；实际 CI 运行日志决定结果。

便携几何正控验证来源 PDF 图片结构及独立四角映射，垂直翻转反控拒绝；不能替代 Apple SDK/实际原生 raster 与 Vision。即使该探针通过，也不代表真实应用、任意 PDF 结构、完整双层文字写入、取消和发布已通过。
