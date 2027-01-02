import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import { GeneralSection } from "./GeneralSection";
import { ControlledHarness } from "./testUtils";

describe("GeneralSection", () => {
  test("renders default save policy without recent files placeholder", () => {
    render(<GeneralSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
    expect(screen.getByLabelText("外观")).toHaveValue("light");
    expect(screen.getByLabelText("默认保存策略")).toBeInTheDocument();
    expect(screen.queryByText(/最近文件/)).not.toBeInTheDocument();
  });

  test("emits save policy change", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <GeneralSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    await user.selectOptions(screen.getByLabelText("默认保存策略"), "ask-each-time");

    const lastCall = onChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.defaultSavePolicy).toBe("ask-each-time");
  });

  test("emits theme preference change without leaving the general section", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <GeneralSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    await user.selectOptions(screen.getByLabelText("外观"), "dark");

    const lastCall = onChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.themePreference).toBe("dark");
    expect(screen.queryByRole("region", { name: "最近文件" })).not.toBeInTheDocument();
  });


  test("commits default save directory on blur and clears on empty", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <GeneralSection
            settings={settings}
            onChange={(next) => {
              onChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    const dirInput = screen.getByLabelText(/默认保存目录/);
    await user.type(dirInput, "/tmp/faropdf");
    await user.tab();
    const lastWithDir = onChange.mock.calls.at(-1)?.[0];
    expect(lastWithDir?.defaultSaveDirectory).toBe("/tmp/faropdf");

    await user.clear(dirInput);
    await user.tab();
    const lastCleared = onChange.mock.calls.at(-1)?.[0];
    expect(lastCleared?.defaultSaveDirectory).toBeUndefined();
  });

  test.each([false, true])("history is not exposed or changed in General (reader mode %s)", async (readerMode) => {
    const user = userEvent.setup();
    const settings = createDefaultAppSettings();
    const file = { path: "/fixtures/example.pdf", name: "example.pdf", lastOpenedAt: "2026-06-04" };
    settings.recentFiles = [file];
    const actions = { openRecent: vi.fn(), removeRecent: vi.fn(), clearRecent: vi.fn() };
    const onChange = vi.fn();
    const { container } = render(<GeneralSection settings={settings} onChange={onChange} readerActions={readerMode ? actions : undefined} />);
    expect(container.querySelector(".settings-recent")).toBeNull();
    expect(screen.queryByText(/最近/)).not.toBeInTheDocument();
    expect(screen.queryByText(file.name)).not.toBeInTheDocument();
    if (readerMode) expect(screen.queryByLabelText("默认保存策略")).not.toBeInTheDocument();
    else expect(screen.getByLabelText("默认保存策略")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("外观"), "dark");
    expect(onChange.mock.calls.at(-1)?.[0].recentFiles).toEqual([file]);
    expect(actions.openRecent).not.toHaveBeenCalled();
    expect(actions.removeRecent).not.toHaveBeenCalled();
    expect(actions.clearRecent).not.toHaveBeenCalled();
  });
});
