# 第三方材料说明

FaroPDF 的项目授权见 [LICENSE](LICENSE)。以下组件与素材保留各自的作者、许可和使用条件。此页说明本机阅读版候选的核对方法，公开分发前需要按目标平台、构建选项及实际随包文件重新核对。

## 前端与字体

- 用锁文件安装依赖后执行 `pnpm run build`。Vite 按生产构建生成 `dist/THIRD-PARTY-FRONTEND.md`，其中包含实际参与前端打包的依赖声明。仅用于开发和测试的包另见 [pnpm-lock.yaml](pnpm-lock.yaml)。
- PDF.js 另带标准字体。构建会将相应字体和 `LICENSE_FOXIT`、`LICENSE_LIBERATION` 一同放入 `dist/standard_fonts/`。本地试用包外附一份便于阅读的声明。
- 预定义字符映射取自锁定版本的 `pdfjs-dist/cmaps`。构建原样提供压缩映射表和 `dist/cmaps/LICENSE`。两份本机候选另附 `THIRD-PARTY/frontend/cmaps/LICENSE`，保留 Adobe 版权、许可条件与免责声明。
- 批注汇总、图章与中文文本框使用本地思源黑体，见 [字体许可](assets/fonts/LICENSE-SourceHanSans.txt)。打包时包含原始字体，写出 PDF 时按所用字形嵌入子集。前端依赖清单同时覆盖写入线程实际打入的 pdf-lib 和 fontkit 等组件。
- 作者二维码用途见 [图片说明](src/assets/QRCODE_LICENSE.md)。项目名称、图标和二维码不随第三方库授权。产品参考截图、内部试读资料不属于候选包。

## 桌面依赖

桌面端由 Tauri 与 Rust 依赖构建。应以 [Cargo.lock](src-tauri/Cargo.lock)、目标平台和实际启用的功能为准。在 Apple 芯片的 macOS 上可从项目根目录执行以下命令核对常规依赖树。

```sh
cargo tree --manifest-path src-tauri/Cargo.toml --locked \
  --target aarch64-apple-darwin --features tauri/custom-protocol \
  --edges normal --prefix none --format '{p}' | sort -u
```

此清单包含可能只参与构建的组件。不能从版本锁或依赖树直接推出所有二进制链接情况。

## 本机候选随附材料

本次本机压缩包在应用或源码目录旁附带 `THIRD-PARTY/`。其中 `frontend.json` 和 `rust.csv` 索引声明，`mpl-source/` 保存本次筛出的 MPL 组件的对应注册包源码，补充文本的来源和待核项见该目录内的说明。在该目录执行 `shasum -a 256 -c SHA256SUMS` 可以核对材料完整性。

普通源码检出与单独执行构建命令不会自动生成这套外附材料。涉及再分发时，还需复核平台 SDK 衍生文件、上游子目录中的独立通知、素材使用范围和实际修改情况。许可清单不构成公开发布或改变项目授权的批准。
