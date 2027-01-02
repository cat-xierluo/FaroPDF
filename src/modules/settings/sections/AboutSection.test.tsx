import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import * as appMetadata from "../../../shared/app/metadata";
import type {
  AppUpdateApplyResult,
  AppUpdateCapability,
  AppUpdateCheckOutcome,
  AppUpdateClient,
  AppUpdateProgress,
} from "../../../shared/update";
import { AboutSection } from "./AboutSection";
import * as feedbackActions from "./aboutFeedback";

function createMockUpdateClient(overrides?: {
  capability?: AppUpdateCapability;
  outcome?: AppUpdateCheckOutcome;
  applyResult?: AppUpdateApplyResult;
  applyProgress?: AppUpdateProgress[];
}): AppUpdateClient & {
  checkForAppUpdate: ReturnType<typeof vi.fn>;
  downloadAndInstallUpdate: ReturnType<typeof vi.fn>;
} {
  const capability = overrides?.capability ?? { inTauri: true, endpointConfigured: true };
  const outcome: AppUpdateCheckOutcome =
    overrides?.outcome ?? { kind: "latest", currentVersion: "0.1.0" };
  const applyProgress = overrides?.applyProgress ?? [];
  const applyResult: AppUpdateApplyResult = overrides?.applyResult ?? { kind: "installed" };

  const checkForAppUpdate = vi.fn(async () => outcome);
  const downloadAndInstallUpdate = vi.fn(
    async (onProgress?: (p: AppUpdateProgress) => void) => {
      if (onProgress) {
        for (const p of applyProgress) {
          onProgress(p);
        }
      }
      return applyResult;
    },
  );
  return {
    detectCapability: vi.fn(async () => capability),
    checkForAppUpdate,
    downloadAndInstallUpdate,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AboutSection", () => {
  test("renders app name, version, homepage and repository link", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);

    expect(screen.getByText("FaroPDF").tagName).toMatch(/H3/);
    expect(screen.getByTestId("about-check-update")).toHaveClass("settings-action-button");
    expect(screen.getByText(/^0\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "官网" })).toHaveAttribute(
      "href",
      expect.stringContaining("github.com/cat-xierluo/FaroPDF"),
    );
    expect(screen.getByRole("link", { name: "GitHub 仓库" })).toHaveAttribute(
      "href",
      expect.stringContaining("github.com/cat-xierluo/FaroPDF"),
    );
  });

  test("renders app icon with alt text", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    const icon = screen.getByAltText("FaroPDF 应用图标");
    expect(icon).toBeInTheDocument();
    expect(icon.tagName).toBe("IMG");
  });

  test("renders author card with GitHub link when configured", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    expect(screen.getByTestId("about-author")).toHaveTextContent(/maoking|GitHub/);
  });

  test("author footer has an explicit public QR link rather than a persistent image", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    const author = screen.getByTestId("about-author");
    expect(author.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "微信公众号" })).toHaveAttribute("href", "https://github.com/cat-xierluo/FaroPDF/blob/main/src/assets/wechat-qrcode.png");
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/cat-xierluo");
  });

  test("product, update info, secondary links, feedback and footer are independent in document order", () => {
    render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} onOpenReleaseLog={vi.fn()} />);
    const blocks = ["about-app", "about-info-panel", "about-links", "about-feedback", "about-author"].map(id => screen.getByTestId(id));
    expect(blocks.every((block, index) => !index || !!(blocks[index - 1]!.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    expect(screen.getByTestId("about-info-panel")).toContainElement(screen.getByTestId("about-check-update"));
    expect(screen.getByTestId("about-auto-update-toggle").closest(".about-info-panel")).toBe(blocks[1]);
    expect(screen.getByRole("button", { name: "索拉里斯星·值班记录" })).toHaveClass("about-link");
    expect(screen.getByAltText("FaroPDF 应用图标")).toHaveAttribute("width", "54");
  });

  test.each(["合成定位", undefined, "   "])("product description always provides the shared settings hint (%s)", (description) => {
    const metadata = appMetadata.readAppMetadata();
    vi.spyOn(appMetadata, "readAppMetadata").mockReturnValue({ ...metadata, description });
    render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} />);
    const section = screen.getByRole("region", { name: "关于" });
    const hints = section.querySelectorAll(".settings-section__hint");
    expect(hints).toHaveLength(1);
    expect(screen.getByTestId("about-app")).toContainElement(hints[0] as HTMLElement);
    expect(hints[0]).toHaveTextContent(description?.trim() || "独立 PDF 阅读器，用于日常阅读、批注、OCR 与页面整理。");
  });

  test("does not render the legacy placeholder footnote about future iterations", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    expect(
      screen.queryByText(/作者卡暂为占位，公众号二维码和详细联系方式将在后续迭代补齐/),
    ).not.toBeInTheDocument();
  });

  test("check update shows unsupported when not running in Tauri", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      capability: { inTauri: false, endpointConfigured: false },
      outcome: { kind: "unsupported", reason: "test reason" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));

    expect(client.checkForAppUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByText("当前环境不支持自动更新")).toBeInTheDocument();
    expect(screen.getByText("test reason")).toBeInTheDocument();
  });

  test("check update shows latest status when current version is up to date", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: { kind: "latest", currentVersion: "0.1.0" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));

    await waitFor(() => {
      expect(screen.getByText("已是最新版本")).toBeInTheDocument();
    });
    expect(screen.getByText(/当前版本 0\.1\.0/)).toBeInTheDocument();
    expect(screen.queryByTestId("about-install-update")).not.toBeInTheDocument();
  });

  test("check update shows install button when an update is available", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
        releaseNotes: "新增搜索功能",
      },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));

    await waitFor(() => {
      expect(screen.getByTestId("about-install-update")).toBeInTheDocument();
      expect(screen.getByTestId("about-install-update")).toHaveClass("settings-action-button");
    });
    expect(screen.getByText(/0\.1\.0 升级到 0\.2\.0/)).toBeInTheDocument();
  });

  test("check update surfaces error message from the service", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: { kind: "error", message: "network unreachable" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));

    await waitFor(() => {
      expect(screen.getByText("检查更新失败")).toBeInTheDocument();
    });
    expect(screen.getByText("network unreachable")).toBeInTheDocument();
  });

  test("install button triggers download with progress and reaches downloaded state", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
      },
      applyProgress: [
        { downloadedBytes: 0, totalBytes: 1000 },
        { downloadedBytes: 500, totalBytes: 1000 },
        { downloadedBytes: 1000, totalBytes: 1000 },
      ],
      applyResult: { kind: "installed" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));
    const installButton = await screen.findByTestId("about-install-update");
    await user.click(installButton);

    expect(client.downloadAndInstallUpdate).toHaveBeenCalledTimes(1);
    expect(client.downloadAndInstallUpdate.mock.calls[0]?.[0]).toBeInstanceOf(Function);

    await waitFor(() => {
      expect(screen.getAllByText(/更新已下载/).length).toBeGreaterThan(0);
    });
  });

  test("install button surfaces error from the service", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
      },
      applyResult: { kind: "error", message: "签名校验失败" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));
    const installButton = await screen.findByTestId("about-install-update");
    await user.click(installButton);

    await waitFor(() => {
      expect(screen.getByText("签名校验失败")).toBeInTheDocument();
    });
  });

  // ISS-021 follow-up（DEC-056）：autoUpdateCheck 设置项 + About section 挂载时
  // 自动检查契约。下面 6 项覆盖：toggle 默认值 / 切换持久化 / 自动检查触发 / 关
  // 闭时跳过 / 手动按钮始终可用 / 切换到 false 后再次 mount 仍跳过。

  test("auto-update toggle is on by default", () => {
    render(<AboutSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    const toggle = screen.getByTestId("about-auto-update-toggle").querySelector("input");
    expect(toggle).not.toBeNull();
    expect((toggle as HTMLInputElement).checked).toBe(true);
  });

  test("toggling auto-update off persists autoUpdateCheck=false via onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<AboutSection settings={createDefaultAppSettings()} onChange={onChange} />);

    const toggle = screen.getByTestId("about-auto-update-toggle").querySelector("input") as HTMLInputElement;
    await user.click(toggle);

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0] as ReturnType<typeof createDefaultAppSettings>;
    expect(next.autoUpdateCheck).toBe(false);
  });

  test("toggling auto-update back on persists autoUpdateCheck=true via onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(<AboutSection settings={settings} onChange={onChange} />);

    const toggle = screen.getByTestId("about-auto-update-toggle").querySelector("input") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await user.click(toggle);

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0] as ReturnType<typeof createDefaultAppSettings>;
    expect(next.autoUpdateCheck).toBe(true);
  });

  test("auto-checks for updates on mount when autoUpdateCheck is true", async () => {
    const client = createMockUpdateClient({
      outcome: { kind: "latest", currentVersion: "0.1.0" },
    });
    render(
      <AboutSection
        settings={createDefaultAppSettings()}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await waitFor(() => {
      expect(client.checkForAppUpdate).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText("已是最新版本")).toBeInTheDocument();
  });

  test("does NOT auto-check on mount when autoUpdateCheck is false", async () => {
    const client = createMockUpdateClient({
      outcome: { kind: "latest", currentVersion: "0.1.0" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    // 等待一个 microtask 周期：若有自动检查会在 await 后 resolve
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.checkForAppUpdate).not.toHaveBeenCalled();
    // 状态保持 idle
    expect(screen.getByText("未检查")).toBeInTheDocument();
  });

  test("manual check button still works when autoUpdateCheck is false", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: { kind: "latest", currentVersion: "0.1.0" },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    // 关闭自动检查 → 初始 mount 不调
    expect(client.checkForAppUpdate).not.toHaveBeenCalled();

    // 手动点击按钮 → 仍能触发
    await user.click(screen.getByTestId("about-check-update"));

    await waitFor(() => {
      expect(client.checkForAppUpdate).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText("已是最新版本")).toBeInTheDocument();
  });

  // ISS-021 增量更新失败回退：9→10 态 fallback 分支测试。

  test("install shows fallback status and GitHub Releases link when fallback result returned", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
      },
      applyResult: {
        kind: "fallback",
        message: "网络连接中断，正在回退到完整安装包。",
        releasesUrl: "https://github.com/cat-xierluo/FaroPDF/releases",
      },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));
    const installButton = await screen.findByTestId("about-install-update");
    await user.click(installButton);

    await waitFor(() => {
      expect(screen.getByText("正在回退到完整安装…")).toBeInTheDocument();
    });
    expect(screen.getByText(/网络连接中断/)).toBeInTheDocument();
    const fallbackLink = screen.getByTestId("about-fallback-releases-link");
    expect(fallbackLink).toHaveAttribute(
      "href",
      "https://github.com/cat-xierluo/FaroPDF/releases",
    );
  });

  test("fallback status does not show install button", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
      },
      applyResult: {
        kind: "fallback",
        message: "增量更新下载重试已用尽，正在回退到完整安装包。",
        releasesUrl: "https://github.com/cat-xierluo/FaroPDF/releases",
      },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));
    const installButton = await screen.findByTestId("about-install-update");
    await user.click(installButton);

    await waitFor(() => {
      expect(screen.getByText("正在回退到完整安装…")).toBeInTheDocument();
    });
    // fallback 状态下不应显示"下载并安装"按钮
    expect(screen.queryByTestId("about-install-update")).not.toBeInTheDocument();
  });

  test("check update button is re-enabled after fallback", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient({
      outcome: {
        kind: "available",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
      },
      applyResult: {
        kind: "fallback",
        message: "更新包签名校验失败，正在回退到完整安装包。",
        releasesUrl: "https://github.com/cat-xierluo/FaroPDF/releases",
      },
    });
    const settings = { ...createDefaultAppSettings(), autoUpdateCheck: false };
    render(
      <AboutSection
        settings={settings}
        onChange={() => undefined}
        updateClient={client}
      />,
    );

    await user.click(screen.getByTestId("about-check-update"));
    const installButton = await screen.findByTestId("about-install-update");
    await user.click(installButton);

    await waitFor(() => {
      expect(screen.getByText("正在回退到完整安装…")).toBeInTheDocument();
    });

    // 检查更新按钮应可再次点击
    const checkButton = screen.getByTestId("about-check-update");
    expect(checkButton).not.toBeDisabled();
  });
  test("checking state stays disabled until existing service resolves; no new download retry inferred", async () => {
    const user = userEvent.setup();
    const client = createMockUpdateClient();
    let finish!: (outcome: AppUpdateCheckOutcome) => void;
    client.checkForAppUpdate.mockImplementationOnce(() => new Promise<AppUpdateCheckOutcome>(resolve => { finish = resolve; }));
    render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} updateClient={client} />);
    await user.click(screen.getByTestId("about-check-update"));
    expect(screen.getByTestId("about-check-update")).toBeDisabled();
    expect(screen.getByTestId("about-info-panel").querySelector('[data-status="checking"]')).toBeInTheDocument();
    finish({ kind: "error", message: "synthetic check failure" });
    await screen.findByText("synthetic check failure");
    expect(screen.getByTestId("about-check-update")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "重试下载" })).not.toBeInTheDocument();
    expect(client.downloadAndInstallUpdate).not.toHaveBeenCalled();
  });

  test("feedback explicitly copies then requests a generic draft; never opens on edit", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(feedbackActions, "copyFeedback").mockResolvedValue(undefined);
    const open = vi.spyOn(feedbackActions, "openFeedbackDraft").mockResolvedValue(undefined);
    const save = vi.spyOn(feedbackActions, "saveFeedback").mockResolvedValue("saved");
    const client = createMockUpdateClient();
    render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} updateClient={client} />);
    const input = screen.getByRole("textbox", { name: "反馈内容" });
    const copyButton = screen.getByRole("button", { name: "复制并打开 issue" });
    expect(copyButton).toBeDisabled();
    await user.type(input, "合成反馈: A&B");
    expect(copy).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
    await user.click(copyButton);
    await screen.findByText(/反馈已复制，已请求打开 GitHub 草稿/);
    expect(copy).toHaveBeenCalledWith(expect.stringContaining("合成反馈: A&B"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]).toEqual([expect.stringMatching(/^0\./)]);
    expect(copy.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]!);
    expect(screen.getByRole("link", { name: "手动打开 GitHub 草稿" })).toHaveAttribute("href", expect.stringContaining("github.com/cat-xierluo/FaroPDF/issues/new?"));
    expect(input).toHaveValue("合成反馈: A&B");
    expect(client.checkForAppUpdate).not.toHaveBeenCalled();
    expect(client.downloadAndInstallUpdate).not.toHaveBeenCalled();
  });

  test("clipboard failure never opens external site; export is explicit and retention is truthful", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(feedbackActions, "copyFeedback").mockRejectedValue(new Error("synthetic denied"));
    const open = vi.spyOn(feedbackActions, "openFeedbackDraft").mockResolvedValue(undefined);
    const save = vi.spyOn(feedbackActions, "saveFeedback").mockResolvedValueOnce("cancelled").mockResolvedValueOnce("download");
    render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} />);
    const input = screen.getByRole("textbox", { name: "反馈内容" });
    await user.type(input, "合成反馈");
    await user.click(screen.getByRole("button", { name: "复制并打开 issue" }));
    await screen.findByText(/复制失败/);
    expect(copy).toHaveBeenCalledTimes(1); expect(open).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "另存为 Markdown" }));
    await screen.findByText(/已取消另存/);
    expect(input).toHaveValue("合成反馈");
    await user.click(screen.getByRole("button", { name: "另存为 Markdown" }));
    await screen.findByText(/已请求下载 Markdown/);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0]?.[0]).toContain("合成反馈");
    expect(open).not.toHaveBeenCalled(); expect(input).toHaveValue("合成反馈");
  });

  test("opening failure retains copied draft and leaving during copy does not open", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(feedbackActions, "copyFeedback").mockResolvedValueOnce(undefined);
    const open = vi.spyOn(feedbackActions, "openFeedbackDraft").mockRejectedValue(new Error("synthetic blocked"));
    const view = render(<AboutSection settings={{ ...createDefaultAppSettings(), autoUpdateCheck: false }} onChange={() => undefined} />);
    await user.type(screen.getByRole("textbox", { name: "反馈内容" }), "合成反馈");
    await user.click(screen.getByRole("button", { name: "复制并打开 issue" }));
    await screen.findByText(/反馈已复制；无法打开/);
    expect(screen.getByRole("link", { name: "手动打开 GitHub 草稿" })).toBeInTheDocument();
    let finish!: () => void;
    copy.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await user.click(screen.getByRole("button", { name: "复制并打开 issue" }));
    expect(screen.getByRole("textbox", { name: "反馈内容" })).toBeDisabled();
    view.unmount();
    finish();
    await Promise.resolve();
    expect(open).toHaveBeenCalledTimes(1);
  });

});
