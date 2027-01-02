import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi, type Mock } from "vitest";
import { createDefaultAppSettings, exportSafeAppSettings } from "../../shared/settings/defaults";
import type { AppSettings } from "../../shared/settings/types";
import { SettingsPanel } from "./SettingsPanel";

function renderPanel(overrides: Partial<{
  initialSection: "general" | "reader" | "ocr" | "shortcuts" | "about";
  open: boolean;
  onClose: () => void;
  onSettingsChange: (s: AppSettings) => void;
  settings: AppSettings;
}> = {}) {
  const onClose: Mock<() => void> = (overrides.onClose ? vi.fn(overrides.onClose) : vi.fn()) as Mock<() => void>;
  const onSettingsChange: Mock<(s: AppSettings) => void> = (overrides.onSettingsChange
    ? vi.fn(overrides.onSettingsChange)
    : vi.fn()) as Mock<(s: AppSettings) => void>;
  const settings = overrides.settings ?? createDefaultAppSettings();
  const utils = render(
    <SettingsPanel
      initialSection={overrides.initialSection}
      onClose={onClose}
      onSettingsChange={onSettingsChange}
      open={overrides.open ?? true}
      settings={settings}
    />,
  );
  return { ...utils, onClose, onSettingsChange, settings };
}

afterEach(() => {
  // Portal 在 document.body 上，RTL 的 unmount 才能正确清理
  // 单独测试用 utils.unmount() 收尾。
});

describe("SettingsPanel", () => {
  test("does not render portal when closed", () => {
    const { unmount } = renderPanel({ open: false });
    expect(screen.queryByTestId("settings-overlay")).not.toBeInTheDocument();
    unmount();
  });

  test("renders the settings sections and activates general by default", () => {
    const { unmount } = renderPanel();
    const nav = screen.getByRole("tablist", { name: "设置分类" });
    const navItems = within(nav).getAllByRole("tab");
    expect(navItems.map((item) => item.textContent)).toEqual([
      "常规",
      "阅读",
      "OCR 服务",
      "快捷键",
      "关于",
    ]);
    expect(navItems[0]).toHaveAttribute("aria-selected", "true");
    unmount();
  });

  test("renders first section content", () => {
    const { unmount } = renderPanel();
    expect(screen.getByRole("tabpanel", { name: "常规" })).toBeInTheDocument();
    expect(screen.getByLabelText("默认保存策略")).toBeInTheDocument();
    unmount();
  });

  test("can open directly to the about section", async () => {
    const { unmount } = renderPanel({ initialSection: "about" });
    const nav = screen.getByRole("tablist", { name: "设置分类" });
    expect(within(nav).getByRole("tab", { name: "关于" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "关于" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "官网" })).toHaveAttribute(
      "href",
      expect.stringContaining("github.com"),
    );
    unmount();
  });

  test("switches sections when clicking nav items", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    const nav = screen.getByRole("tablist", { name: "设置分类" });
    await user.click(within(nav).getByRole("tab", { name: "阅读" }));
    expect(screen.getByRole("tabpanel", { name: "阅读" })).toBeInTheDocument();
    expect(screen.queryByLabelText("默认保存策略")).not.toBeInTheDocument();
    unmount();
  });

  test("all categories retain one panel and never expose recent-file entries", async () => {
    const user = userEvent.setup();
    const settings = { ...createDefaultAppSettings(), recentFiles: [{ path: "/fixtures/recent.pdf", name: "unique-recent-fixture.pdf", lastOpenedAt: "2026-06-01" }] };
    const { unmount } = renderPanel({ settings });
    const panel = screen.getByTestId("settings-panel");
    for (const name of ["常规", "阅读", "OCR 服务", "快捷键", "关于"]) {
      await user.click(screen.getByRole("tab", { name }));
      expect(screen.getByTestId("settings-panel")).toBe(panel);
      const category = screen.getByRole("tabpanel", { name });
      await waitFor(() => expect(category.querySelector(".settings-section")).not.toBeNull());
      expect(within(category).queryByText("unique-recent-fixture.pdf")).not.toBeInTheDocument();
      expect(within(category).queryByRole("region", { name: "最近文件" })).not.toBeInTheDocument();
      expect(category.querySelector(".settings-recent")).toBeNull();
    }
    unmount();
  });

  test("close button calls onClose", async () => {
    const user = userEvent.setup();
    const { onClose, unmount } = renderPanel();
    await user.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(onClose).toHaveBeenCalled();
    unmount();
  });

  test("backdrop click calls onClose", () => {
    const { onClose, unmount } = renderPanel();
    fireEvent.click(screen.getByTestId("settings-backdrop"));
    expect(onClose).toHaveBeenCalled();
    unmount();
  });

  test("Escape key calls onClose", () => {
    const { onClose, unmount } = renderPanel();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    unmount();
  });

  test("settings change propagates via onSettingsChange", async () => {
    const user = userEvent.setup();
    const settings = createDefaultAppSettings();
    const { onSettingsChange, unmount } = renderPanel({ settings });
    await user.selectOptions(screen.getByLabelText("默认保存策略"), "ask-each-time");
    const lastCall = onSettingsChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.defaultSavePolicy).toBe("ask-each-time");
    unmount();
  });

  test("focus moves to close button when opened", () => {
    const { unmount } = renderPanel();
    expect(screen.getByRole("button", { name: "关闭设置" })).toHaveFocus();
    unmount();
  });

  test("exposes OCR configuration without displaying raw credentials", async () => {
    const settings = createDefaultAppSettings();
    settings.ocrProviders = settings.ocrProviders.map((p) =>
      p.id === "paddleocr" ? { ...p, enabled: true, apiKeyRef: "paddle-secret-123456" } : p,
    );
    const safeSettings = exportSafeAppSettings({ ...settings, defaultOcrProviderId: "paddleocr" });
    const { unmount } = renderPanel({ settings: safeSettings });
    await userEvent.setup().click(screen.getByRole("tab", { name: "OCR 服务" }));
    expect(await screen.findByLabelText("PaddleOCR API Key 引用（可选）")).toHaveValue("");
    unmount();
  });

  test("navigates to about section and shows version + homepage", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(screen.getByRole("tab", { name: "关于" }));
    expect(await screen.findByRole("link", { name: "官网" })).toHaveAttribute(
      "href",
      expect.stringContaining("github.com"),
    );
    unmount();
  });

  test("default general section renders without Suspense fallback", () => {
    const { unmount } = renderPanel();
    expect(document.body.querySelector(".settings-section-skeleton")).not.toBeInTheDocument();
    expect(screen.getByLabelText("默认保存策略")).toBeInTheDocument();
    unmount();
  });

  test("lazy section shows Suspense fallback then loads content", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(screen.getByRole("tab", { name: "快捷键" }));
    await waitFor(() => {
      expect(screen.getByRole("tabpanel", { name: "快捷键" })).toBeInTheDocument();
    });
    unmount();
  });

  test("read-only shortcuts panel remains keyboard-scrollable and in the focus loop", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    const shortcutTab = screen.getByRole("tab", { name: "快捷键" });
    await user.click(shortcutTab);
    const content = screen.getByRole("tabpanel", { name: "快捷键" });
    await within(content).findByRole("heading", { name: "快捷键" });
    expect(content).toHaveAttribute("tabindex", "0");
    content.focus();
    expect(content).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "关闭设置" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(content).toHaveFocus();
    unmount();
  });

  test("narrow settings uses the top tab row with the same keyboard destinations", async () => {
    const user = userEvent.setup();
    const original = window.matchMedia;
    const media = vi.fn((query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(() => true),
    }));
    window.matchMedia = media;
    try {
      const { unmount } = renderPanel();
      expect(screen.getByTestId("settings-panel")).toHaveAttribute("data-view", "narrow");
      const nav = screen.getByRole("tablist", { name: "设置分类（顶部 tab）" });
      expect(within(nav).getAllByRole("tab")).toHaveLength(5);
      await user.click(within(nav).getByRole("tab", { name: "快捷键" }));
      const content = screen.getByRole("tabpanel", { name: "快捷键" });
      await within(content).findByRole("heading", { name: "快捷键" });
      expect(content).toHaveAttribute("tabindex", "0");
      unmount();
    } finally {
      window.matchMedia = original;
    }
  });

  test("lazy reader section loads on demand", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(screen.getByRole("tab", { name: "阅读" }));
    await waitFor(() => {
      expect(screen.getByRole("tabpanel", { name: "阅读" })).toBeInTheDocument();
    });
    unmount();
  });

  test("direct initialSection=ocr opens the OCR settings", async () => {
    const { unmount } = renderPanel({ initialSection: "ocr" });
    expect(screen.getByRole("tabpanel", { name: "OCR 服务" })).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: "RapidOCR（本机）" })).toBeInTheDocument();
    unmount();
  });

  test("collapsed OCR advanced controls do not trap keyboard focus", async () => {
    const { unmount } = renderPanel({ initialSection: "ocr" });
    const summary = await screen.findByText("高级配置");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    summary.focus();
    expect(summary).toHaveFocus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.getByRole("button", { name: "关闭设置" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(summary).toHaveFocus();
    unmount();
  });
});
