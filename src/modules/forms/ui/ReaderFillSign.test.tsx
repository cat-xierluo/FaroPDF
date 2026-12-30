import { readFile } from "node:fs/promises";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { expect, test, vi } from "vitest";
import type { ReaderController } from "../../reader";
import ReaderFillSign from "./ReaderFillSign";

const output = vi.hoisted(() => vi.fn(async (_name: string, _bytes: Uint8Array) => "saved" as const));
vi.mock("../../export/saveReviewCopy", async importOriginal => ({ ...(await importOriginal<typeof import("../../export/saveReviewCopy")>()), saveReviewCopy: output }));

test("真实表单字段经面板修改并另存新 PDF，不改变原始字节", async () => {
  const bytes = new Uint8Array(await readFile("tests/fixtures/forms/reference-form.pdf"));
  const before = bytes.slice();
  const reader = {
    state: { document: { documentId: "fixture", name: "fixture.pdf", pageCount: 1, currentPage: 1 } },
    getFileBytes: async () => bytes.slice(),
    getPageViewport: async () => ({ width: 612, height: 792, rotation: 0, viewBox: [0, 0, 612, 792] }),
    renderPageToCanvas: async () => {},
  } as unknown as ReaderController;
  const busy = vi.fn();
  render(<ReaderFillSign reader={reader} onClose={() => {}} onBusyChange={busy} />);
  const input = await screen.findByLabelText("client_name", undefined, { timeout: 5000 });
  fireEvent.change(input, { target: { value: "Alice Example" } });
  expect(busy).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByText("另存新 PDF"));
  await waitFor(() => expect(output).toHaveBeenCalledTimes(1));
  const [name, result] = output.mock.calls[0];
  expect(name).toBe("fixture-填写签名.pdf");
  const pdf = await PDFDocument.load(result);
  expect(pdf.getForm().getTextField("client_name").getText()).toBe("Alice Example");
  expect(bytes).toEqual(before);
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(false));
  fireEvent.click(screen.getByLabelText("accepted"));
  fireEvent.click(screen.getByText("另存新 PDF"));
  await waitFor(() => expect(output).toHaveBeenCalledTimes(2));
  const second = await PDFDocument.load(output.mock.calls[1][1]);
  expect(second.getForm().getTextField("client_name").getText()).toBe("Alice Example");
  expect(second.getForm().getCheckBox("accepted").isChecked()).toBe(true);
});


test("刚打开且未修改的填写面板不会阻止切换或要求放弃草稿", async () => {
  const bytes = new Uint8Array(await readFile("tests/fixtures/forms/reference-form.pdf"));
  const reader = {
    state: { document: { documentId: "untouched", name: "fixture.pdf", pageCount: 1, currentPage: 1 } },
    getFileBytes: async () => bytes.slice(),
    getPageViewport: async () => ({ width: 612, height: 792, rotation: 0, viewBox: [0, 0, 612, 792] }),
    renderPageToCanvas: async () => {},
  } as unknown as ReaderController;
  const busy = vi.fn();
  const close = vi.fn();
  render(<ReaderFillSign reader={reader} onClose={close} onBusyChange={busy} />);
  await screen.findByLabelText("client_name", undefined, { timeout: 5000 });
  expect(busy).toHaveBeenLastCalledWith(false);
  fireEvent.click(screen.getByText("关闭", { exact: true }));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByText("放弃修改并关闭")).not.toBeInTheDocument();
});

test("未保存草稿通知父层，关闭先确认，放弃后才关闭", async () => {
  const bytes = new Uint8Array(await readFile("tests/fixtures/forms/reference-form.pdf"));
  const reader = {
    state: { document: { documentId: "draft", name: "fixture.pdf", pageCount: 1, currentPage: 1 } },
    getFileBytes: async () => bytes.slice(),
    getPageViewport: async () => ({ width: 612, height: 792, rotation: 0, viewBox: [0, 0, 612, 792] }),
    renderPageToCanvas: async () => {},
  } as unknown as ReaderController;
  const busy = vi.fn(); const close = vi.fn();
  render(<ReaderFillSign reader={reader} onClose={close} onBusyChange={busy} />);
  fireEvent.change(await screen.findByLabelText("client_name", undefined, { timeout: 5000 }), { target: { value: "draft" } });
  expect(busy).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByText("关闭", { exact: true }));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("放弃修改并关闭"));
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(close).toHaveBeenCalledTimes(1);
});

test("文字层检测期间 reader 回调身份变化不会让已完成的预览失效", async () => {
  const bytes = new Uint8Array(await readFile("tests/fixtures/forms/reference-form.pdf"));
  const makeReader = () => ({
    state: { document: { documentId: "stable", name: "fixture.pdf", pageCount: 1, currentPage: 1 } },
    getFileBytes: async () => bytes.slice(),
    getPageViewport: async () => ({ width: 612, height: 792, rotation: 0, viewBox: [0, 0, 612, 792] }),
    renderPageToCanvas: vi.fn(async () => {}),
  }) as unknown as ReaderController;
  const view = render(<ReaderFillSign reader={makeReader()} onClose={vi.fn()} />);
  const canvas = await screen.findByLabelText("点击页面放置");
  await waitFor(() => expect(canvas).toHaveStyle({ cursor: "crosshair" }));
  // 模拟扫描件文字层状态更新导致控制器重建回调：预览必须保持可用。
  for (let index = 0; index < 3; index += 1) view.rerender(<ReaderFillSign reader={makeReader()} onClose={vi.fn()} />);
  expect(canvas).toHaveStyle({ cursor: "crosshair" });
  fireEvent.change(screen.getByLabelText("文字"), { target: { value: "值班记录" } });
  fireEvent.click(canvas);
  // jsdom 没有 2D 上下文，无法真正栅格化文字；关键是点击已进入放置分支，而不是因预览失效被忽略。
  await screen.findByText("无法绘制文字。");
});
