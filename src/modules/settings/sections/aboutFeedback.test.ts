import { describe, expect, test, vi } from "vitest";
import { ABOUT_FEEDBACK_NAME, feedbackIssueUrl, feedbackMarkdown, saveFeedback } from "./aboutFeedback";
import * as saving from "../../export/saveReviewCopy";

describe("about feedback", () => {
  test("Markdown retains authored newlines and Unicode; the fixed issue destination has only generic title/version", () => {
    const text = "合成反馈 & ? # \n第二行\n";
    const markdown = feedbackMarkdown(text, "0.4.1");
    expect(markdown).toBe(`# FaroPDF 反馈\n\n应用版本：0.4.1\n\n## 反馈内容\n\n${text}\n`);
    const url = new URL(feedbackIssueUrl("0.4.1"));
    expect(url.origin + url.pathname).toBe("https://github.com/cat-xierluo/FaroPDF/issues/new");
    expect([...url.searchParams.keys()]).toEqual(["title", "body"]);
    expect(url.searchParams.get("body")).toContain("0.4.1");
    expect(url.searchParams.get("body")).not.toContain("合成反馈");
  });
  test("Markdown export delegates exact UTF-8 bytes to existing save boundary and preserves receipt", async () => {
    const save = vi.spyOn(saving, "saveReviewCopy").mockResolvedValue("cancelled");
    const markdown = feedbackMarkdown("合成反馈", "0.4.1");
    try {
      expect(await saveFeedback(markdown)).toBe("cancelled");
      expect(save).toHaveBeenCalledWith(ABOUT_FEEDBACK_NAME, new TextEncoder().encode(markdown));
    } finally { save.mockRestore(); }
  });
});
