import type { Page } from "playwright";

const indicatorSelector = '[data-testid="status-page-control"] [data-command-id="go-page-number"]';

export async function readStatusPage(page: Page): Promise<string> {
  const text = await page.locator(indicatorSelector + ":visible").innerText();
  const match = /^(?:页码：|Page:\s*)(\d+)\s*\/\s*(\d+)$/.exec(text.trim());
  if (!match) throw new Error("状态栏未显示完整页码：" + text);
  return match[1];
}

export function waitStatusPage(page: Page, current: number, total?: number) {
  return page.waitForFunction(({ selector, current, total }) => {
    const indicator = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(item => item.getClientRects().length);
    const match = /^(?:页码：|Page:\s*)(\d+)\s*\/\s*(\d+)$/.exec(indicator?.textContent?.trim() ?? "");
    return !!indicator?.getClientRects().length && match?.[1] === String(current) &&
      (total === undefined || match[2] === String(total));
  }, { selector: indicatorSelector, current, total });
}

// 操作必须通过真实可见的状态栏按钮展开，不依靠常驻或隐藏输入。
export async function expandStatusPage(page: Page) {
  const trigger = page.locator(indicatorSelector + ":visible");
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const field = page.locator('[data-testid="status-page-control"] input[type="number"]:visible');
  await field.waitFor({ state: "visible" });
  return field;
}

export async function jumpStatusPage(page: Page, target: number) {
  const field = await expandStatusPage(page);
  await field.fill(String(target));
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
}

export async function closeStatusPage(page: Page) {
  const field = page.locator('[data-testid="status-page-control"] input[type="number"]:visible');
  if (await field.isVisible()) {
    await field.press("Escape");
    await field.waitFor({ state: "detached" });
  }
}
