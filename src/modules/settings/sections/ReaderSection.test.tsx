import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import { ReaderSection } from "./ReaderSection";
import { ControlledHarness } from "./testUtils";

describe("ReaderSection", () => {
  test("renders default zoom and view mode controls", () => {
    render(<ReaderSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    expect(screen.getByLabelText(/默认缩放（/)).toBeInTheDocument();
    expect(screen.getByLabelText("默认阅读模式")).toHaveValue("continuous");
    const zoomMode = screen.getByLabelText("默认缩放模式") as HTMLSelectElement;
    expect(zoomMode).toHaveValue("fit-width");
    expect(Array.from(zoomMode.options, option => option.value)).toEqual(["fit-width", "fit-page", "custom"]);
  });

  test("emits zoom change as a number", () => {
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <ReaderSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    const zoomInput = screen.getByLabelText(/默认缩放（/) as HTMLInputElement;
    fireEvent.change(zoomInput, { target: { value: "1.25" } });

    const lastCall = onChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.defaultZoom).toBe(1.25);
  });

  test("清空和越界仅作为输入草稿，失焦时回到上次有效倍率", () => {
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <ReaderSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    const zoomInput = screen.getByLabelText(/默认缩放（/) as HTMLInputElement;
    fireEvent.change(zoomInput, { target: { value: "0.85" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    for (const value of ["", "0", "-1", "0.24", "4.01", "85"]) {
      fireEvent.change(zoomInput, { target: { value } });
      expect(zoomInput).toHaveAttribute("aria-invalid", "true");
      expect(zoomInput).toHaveAccessibleDescription(/当前仍为 85%/);
      fireEvent.blur(zoomInput);
      expect(zoomInput).toHaveValue(0.85);
      expect(zoomInput).toHaveAttribute("aria-invalid", "false");
    }
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test("逐字符输入小数可以经过 0，只有合法数值传给会话", async () => {
    const user = userEvent.setup();
    const values: number[] = [];
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <ReaderSection
            settings={settings}
            onChange={(next) => {
              values.push(next.defaultZoom);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );
    const zoomInput = screen.getByLabelText(/默认缩放（/);
    await user.clear(zoomInput);
    await user.type(zoomInput, "0.85");
    await user.tab();
    expect(zoomInput).toHaveValue(0.85);
    expect(values.at(-1)).toBe(0.85);
    expect(values.every((value) => value >= 0.25 && value <= 4)).toBe(true);
  });

  test("emits view mode change", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <ReaderSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    await user.selectOptions(screen.getByLabelText("默认阅读模式"), "double");

    const lastCall = onChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.defaultViewMode).toBe("double");
    await user.selectOptions(screen.getByLabelText("默认缩放模式"), "fit-page");
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ defaultViewMode: "double", defaultZoomMode: "fit-page" });
    await user.selectOptions(screen.getByLabelText("默认缩放模式"), "fit-width");
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ defaultViewMode: "double", defaultZoomMode: "fit-width" });
  });
});
