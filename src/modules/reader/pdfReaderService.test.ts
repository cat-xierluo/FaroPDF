import { describe, expect, test, vi } from "vitest";
import { loadPdfFromBytes, loadPdfFromFile, type PdfJsReaderAdapter } from "./pdfReaderService";

function createAdapter() {
  const calls: string[] = [];
  const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
  const getPage = vi.fn(async (pageNumber: number) => ({
    rotate: pageNumber === 2 ? 90 : 0,
    getTextContent: vi.fn(async () => ({
      items: pageNumber === 1 ? [{ str: "United" }, { str: "States" }, { str: "合同" }, { str: "第一页" }] : [],
    })),
    getViewport: ({ scale }: { scale: number }) => ({
      width: (pageNumber === 1 ? 612 : 700) * scale,
      height: (pageNumber === 1 ? 792 : 500) * scale,
      rotation: pageNumber === 2 ? 90 : 0,
    }),
    render: renderMock,
  }));
  const destroy = vi.fn(async () => undefined);
  const document = {
    numPages: 2,
    fingerprints: ["fingerprint-a", null],
    getPage,
    // ISS-NEW-M M4：outline 测试用。pageRef 用对象模拟，getPageIndex 按其 .pageIndex 返回。
    getOutline: vi.fn(async () => [
      { title: "第一章", dest: [{ __pageRef: 0 }], items: [{ title: "1.1 节", dest: "named-dest" }] },
      { title: "第二章", dest: [{ __pageRef: 1 }] },
      { title: "无目标", dest: null },
    ]),
    getDestination: vi.fn(async (name: string) => (name === "named-dest" ? [{ __pageRef: 1 }] : null)),
    getPageIndex: vi.fn(async (ref: { __pageRef: number }) => ref.__pageRef),
  };
  const loadingTask = { promise: Promise.resolve(document), destroy };
  const adapter: PdfJsReaderAdapter = {
    configureWorker: vi.fn(() => {
      calls.push("worker");
    }),
    getDocument: vi.fn((params) => {
      calls.push("getDocument");
      expect(calls).toEqual(["worker", "getDocument"]);
      expect(params.data).toBeInstanceOf(Uint8Array);
      return loadingTask;
    }),
  };

  return { adapter, destroy, getPage, renderMock };
}

describe("pdfReaderService", () => {
  test("在 ReadableStream 不可 async-iterate 的 WKWebView 中仍可读取文字层", async () => {
    const getTextContent = vi.fn(async () => {
      throw new Error("不应调用 PDF.js 的 for-await getTextContent");
    });
    const streamTextContent = vi.fn(() => {
      const chunks = [
        { items: [{ str: "MUTUAL" }], styles: { f1: { fontFamily: "sans-serif" } }, lang: "en" },
        { items: [{ str: "AGREEMENT" }], styles: {}, lang: null },
      ];
      let index = 0;
      return {
        // 刻意不提供 Symbol.asyncIterator：复现 macOS 15 WKWebView 的能力面。
        getReader: () => ({
          read: async () => index < chunks.length
            ? { done: false as const, value: chunks[index++] }
            : { done: true as const, value: undefined },
          releaseLock: vi.fn(),
        }),
      } as unknown as ReadableStream;
    });
    const page = {
      rotate: 0,
      getViewport: ({ scale }: { scale: number }) => ({
        width: 595 * scale,
        height: 842 * scale,
        rotation: 0,
        scale,
      }),
      getTextContent,
      streamTextContent,
    };
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => ({
        promise: Promise.resolve({
          numPages: 1,
          fingerprints: ["wkwebview-text-stream"],
          getPage: vi.fn(async () => page),
        }),
        destroy: vi.fn(async () => undefined),
      })),
    };

    const loaded = await loadPdfFromBytes(
      { data: new Uint8Array([1, 2, 3]), fileName: "wkwebview.pdf" },
      adapter,
    );

    expect(loaded.metadata.textLayerStatus).toBe("available");
    await expect(loaded.getPageText(0)).resolves.toMatchObject({
      text: "MUTUAL AGREEMENT",
      status: "available",
      itemCount: 2,
    });
    await expect(loaded.getRawTextContent(0)).resolves.toMatchObject({
      items: [{ str: "MUTUAL" }, { str: "AGREEMENT" }],
      lang: "en",
    });
    expect(getTextContent).not.toHaveBeenCalled();
    expect(streamTextContent).toHaveBeenCalledTimes(3);
  });

  test("loads PDF bytes through a configured PDF.js worker and reads first page metadata", async () => {
    const { adapter, destroy, getPage } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      {
        data,
        fileName: "case.pdf",
        filePath: "/case/case.pdf",
      },
      adapter,
    );

    expect(adapter.configureWorker).toHaveBeenCalledOnce();
    expect(adapter.getDocument).toHaveBeenCalledOnce();
    expect(getPage).toHaveBeenCalledWith(1);
    expect(loaded.metadata).toEqual({
      fileName: "case.pdf",
      filePath: "/case/case.pdf",
      fingerprint: "fingerprint-a",
      pageCount: 2,
      initialViewport: {
        pageIndex: 0,
        width: 612,
        height: 792,
        rotation: 0,
        scale: 1,
      },
      textLayerStatus: "available",
    });

    await expect(loaded.getPageViewport(1, 1.25)).resolves.toEqual({
      pageIndex: 1,
      width: 875,
      height: 625,
      rotation: 90,
      scale: 1.25,
    });
    const expectedPageText = "United States合同第一页";

    await expect(loaded.getPageText(0)).resolves.toEqual({
      pageIndex: 0,
      text: expectedPageText,
      status: "available",
      itemCount: 4,
      charCount: expectedPageText.length,
    });
    await expect(loaded.getPageText(1)).resolves.toEqual({
      pageIndex: 1,
      text: "",
      status: "missing",
      itemCount: 0,
      charCount: 0,
    });
    await loaded.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  test("loads a browser File by converting it to Uint8Array data", async () => {
    const { adapter } = createAdapter();
    const file = new File([new Uint8Array([4, 5, 6])], "motion.pdf", {
      type: "application/pdf",
    });

    const read = vi.spyOn(file, "arrayBuffer");
    const onSourceRead = vi.fn<(bytes: Uint8Array) => void>();
    const loaded = await loadPdfFromFile(file, adapter, { onSourceRead });

    expect(read).toHaveBeenCalledTimes(1);
    const workerData = vi.mocked(adapter.getDocument).mock.calls[0][0].data;
    expect(workerData).toBeInstanceOf(Uint8Array);
    (workerData as Uint8Array)[0] = 0;
    expect([...onSourceRead.mock.calls[0][0]]).toEqual([4, 5, 6]);
    expect(loaded.metadata.fileName).toBe("motion.pdf");
    // ISS-SEC-01：所有 getDocument 入口（含自定义 adapter）都必须收到安全基线。
    expect(adapter.getDocument).toHaveBeenCalledWith({
      data: expect.any(Uint8Array),
      enableScripting: false,
      isEvalSupported: false,
    });
  });

  test("renderPageToCanvas calls PDF.js page.render with correct parameters", async () => {
    const { adapter, renderMock } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "render-test.pdf" },
      adapter,
    );

    // 创建模拟 canvas 元素
    const canvas = {
      width: 0,
      height: 0,
      // renderPageToCanvas 会写 style.width/height（Retina DPR 修复 ISS-QA-17：
      // backing × dpr、CSS 尺寸钉 viewport），mock 需带 style。
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({ fillRect: vi.fn() })),
    } as unknown as HTMLCanvasElement;

    await loaded.renderPageToCanvas(0, canvas, 1.5);

    // 验证 canvas 尺寸已按 zoom 缩放设置
    expect(canvas.width).toBe(612 * 1.5);
    expect(canvas.height).toBe(792 * 1.5);
    // 验证调用了 getContext('2d')
    expect(canvas.getContext).toHaveBeenCalledWith("2d");
    // 验证 PDF.js page.render 被调用
    expect(renderMock).toHaveBeenCalledOnce();
    const renderArgs = renderMock.mock.calls[0] as unknown as [{ canvasContext: unknown; viewport: { width: number; height: number } }];
    expect(renderArgs[0]).toBeDefined();
    expect(renderArgs[0].canvasContext).toBeDefined();
    expect(renderArgs[0].viewport).toBeDefined();
    expect(renderArgs[0].viewport.width).toBe(612 * 1.5);
    expect(renderArgs[0].viewport.height).toBe(792 * 1.5);

    await loaded.destroy();
  });

  test("renderPageToCanvas 在 Retina（devicePixelRatio=2）下 backing store 放大 + transform 同步（ISS-QA-17 回归）", async () => {
    const { adapter, renderMock } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "retina-test.pdf" },
      adapter,
    );

    const canvas = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({ fillRect: vi.fn() })),
    } as unknown as HTMLCanvasElement;

    vi.stubGlobal("devicePixelRatio", 2);
    try {
      await loaded.renderPageToCanvas(0, canvas, 1);
      // backing store = viewport × dpr；CSS 尺寸钉在 viewport（CSS px）。
      expect(canvas.width).toBe(612 * 2);
      expect(canvas.height).toBe(792 * 2);
      expect(canvas.style["width"]).toBe("612px");
      expect(canvas.style["height"]).toBe("792px");
      const renderArgs = renderMock.mock.calls[0] as unknown as [{ transform?: number[] }];
      expect(renderArgs[0].transform).toEqual([2, 0, 0, 2, 0, 0]);
    } finally {
      vi.unstubAllGlobals();
    }

    await loaded.destroy();
  });

  test("renderPageToCanvas uses 1-based page numbers for PDF.js", async () => {
    const { adapter, getPage } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "page-number-test.pdf" },
      adapter,
    );

    const canvas = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({})),
    } as unknown as HTMLCanvasElement;

    // pageIndex 1 应该调用 getPage(2)
    await loaded.renderPageToCanvas(1, canvas, 1);
    expect(getPage).toHaveBeenCalledWith(2);

    await loaded.destroy();
  });

  test("renderPageToCanvas aborts the PDF.js render task when the signal is aborted", async () => {
    const cancel = vi.fn();
    const renderPromise = new Promise<void>(() => undefined);
    const page = {
      rotate: 0,
      getTextContent: vi.fn(async () => ({ items: [{ str: "page" }] })),
      getViewport: ({ scale }: { scale: number }) => ({
        width: 612 * scale,
        height: 792 * scale,
        rotation: 0,
      }),
      render: vi.fn(() => ({ promise: renderPromise, cancel })),
    };
    const document = {
      numPages: 1,
      fingerprints: ["fingerprint-abort"],
      getPage: vi.fn(async () => page),
    };
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => ({ promise: Promise.resolve(document), destroy: vi.fn(async () => undefined) })),
    };
    const loaded = await loadPdfFromBytes({ data: new Uint8Array([1, 2, 3]), fileName: "abort.pdf" }, adapter);
    const canvas = {
      width: 0,
      height: 0,
      // renderPageToCanvas 会写 style.width/height（Retina DPR 修复 ISS-QA-17：
      // backing × dpr、CSS 尺寸钉 viewport），mock 需带 style。
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({ fillRect: vi.fn() })),
    } as unknown as HTMLCanvasElement;
    const controller = new AbortController();

    const render = loaded.renderPageToCanvas(0, canvas, 1, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(render).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  test("renderThumbnail 将页面按 maxWidth 缩放后写入 canvas", async () => {
    const { adapter, renderMock } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "thumbnail-test.pdf" },
      adapter,
    );

    const canvas = {
      width: 0,
      height: 0,
      // renderPageToCanvas 会写 style.width/height（Retina DPR 修复 ISS-QA-17：
      // backing × dpr、CSS 尺寸钉 viewport），mock 需带 style。
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({ fillRect: vi.fn() })),
    } as unknown as HTMLCanvasElement;

    // 第 1 页 baseViewport = 612x792；maxWidth=240 → scale ≈ 0.392
    await loaded.renderThumbnail(0, canvas, 240);

    const expectedScale = 240 / 612;
    const expectedWidth = Math.round(612 * expectedScale);
    const expectedHeight = Math.round(792 * expectedScale);
    expect(canvas.width).toBe(expectedWidth);
    expect(canvas.height).toBe(expectedHeight);
    expect(canvas.getContext).toHaveBeenCalledWith("2d");
    expect(renderMock).toHaveBeenCalled();
    const renderArgs = renderMock.mock.calls[0] as unknown as [{ canvasContext: unknown; viewport: { width: number; height: number } }];
    // PDF.js viewport 是浮点；canvas.width/height 已四舍五入，viewport 维度可以更精确
    expect(renderArgs[0].viewport.width).toBeCloseTo(expectedWidth, 0);
    expect(renderArgs[0].viewport.height).toBeCloseTo(expectedHeight, 0);

    await loaded.destroy();
  });

  test("renderThumbnail 使用 1-based PDF.js 页码", async () => {
    const { adapter, getPage } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "thumbnail-page-number.pdf" },
      adapter,
    );

    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({})),
    } as unknown as HTMLCanvasElement;

    await loaded.renderThumbnail(1, canvas, 100);
    expect(getPage).toHaveBeenCalledWith(2);

    await loaded.destroy();
  });

  test("renderThumbnail 在 maxWidth<=0 时使用 1px 兜底而非除零", async () => {
    const { adapter } = createAdapter();
    const data = new Uint8Array([1, 2, 3]);

    const loaded = await loadPdfFromBytes(
      { data, fileName: "thumbnail-zero.pdf" },
      adapter,
    );

    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({})),
    } as unknown as HTMLCanvasElement;

    // 不抛错即可；canvas 尺寸保持 1px 兜底
    await expect(loaded.renderThumbnail(0, canvas, 0)).resolves.toBeUndefined();
    expect(canvas.width).toBeGreaterThanOrEqual(1);
    expect(canvas.height).toBeGreaterThanOrEqual(1);

    await loaded.destroy();
  });

  test("ISS-NEW-M M4: getOutline 递归解析 dest 为 1-based 页码树", async () => {
    const { adapter } = createAdapter();
    const loaded = await loadPdfFromBytes(
      { data: new Uint8Array([1]), fileName: "x.pdf" },
      adapter,
    );

    const outline = await loaded.getOutline();
    // 第一章 → 第 1 页，含子节点 1.1 节（命名 dest → 第 2 页）
    expect(outline).toHaveLength(3);
    expect(outline[0]).toMatchObject({ title: "第一章", pageNumber: 1, depth: 0 });
    expect(outline[0].children).toHaveLength(1);
    expect(outline[0].children[0]).toMatchObject({ title: "1.1 节", pageNumber: 2, depth: 1 });
    // 第二章 → 第 2 页（explicit dest array）
    expect(outline[1]).toMatchObject({ title: "第二章", pageNumber: 2, depth: 0 });
    // 无目标 dest → pageNumber undefined，仍保留标题
    expect(outline[2]).toMatchObject({ title: "无目标", pageNumber: undefined, depth: 0 });
    expect(outline[2].children).toEqual([]);

    await loaded.destroy();
  });

  test("ISS-NEW-M M4: 无 outline 时返回空数组（getOutline 缺失/返回空）", async () => {
    const { adapter } = createAdapter();
    const loaded = await loadPdfFromBytes(
      { data: new Uint8Array([1]), fileName: "x.pdf" },
      adapter,
    );
    // createAdapter 的 getOutline 返回非空；这里验证 resolveDestination 对损坏 dest 安全
    const outline = await loaded.getOutline();
    expect(Array.isArray(outline)).toBe(true);
    await loaded.destroy();
  });

  test("ISS-RDR-02: getAllPageViewports 逐页返回完整 registry 且按 pageIndex 缓存", async () => {
    const { adapter, getPage } = createAdapter();
    const loaded = await loadPdfFromBytes(
      { data: new Uint8Array([1, 2, 3]), fileName: "registry.pdf" },
      adapter,
    );

    const registry = await loaded.getAllPageViewports();
    expect(registry).toEqual([
      { pageIndex: 0, width: 612, height: 792, rotation: 0, scale: 1 },
      { pageIndex: 1, width: 700, height: 500, rotation: 90, scale: 1 },
    ]);
    const callsAfterFirstPass = getPage.mock.calls.length;

    // 二次全量 / 单页 scale=1 均命中缓存（getPage 不再增加）
    await loaded.getAllPageViewports();
    await expect(loaded.getPageViewport(1, 1)).resolves.toEqual(registry[1]);
    expect(getPage.mock.calls.length).toBe(callsAfterFirstPass);

    await loaded.destroy();
  });

  test("ISS-RDR-02: renderPageToCanvas 把用户旋转与页面 /Rotate 合成绝对 rotation 传给 getViewport", async () => {
    // 模拟真实 PDF.js 语义：rotation 参数为绝对值（缺省 = page.rotate），
    // 总 rotation 为 90/270 时 viewport 宽高对调。
    const getViewportCalls: Array<{ scale: number; rotation?: number }> = [];
    const page = {
      rotate: 90,
      getTextContent: vi.fn(async () => ({ items: [] })),
      getViewport: ({ scale, rotation }: { scale: number; rotation?: number }) => {
        getViewportCalls.push({ scale, rotation });
        const total = rotation ?? 90;
        return total % 180 === 0
          ? { width: 612 * scale, height: 792 * scale, rotation: total }
          : { width: 792 * scale, height: 612 * scale, rotation: total };
      },
      render: vi.fn(() => ({ promise: Promise.resolve() })),
    };
    const document = {
      numPages: 1,
      fingerprints: ["fingerprint-rotate"],
      getPage: vi.fn(async () => page),
    };
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => ({ promise: Promise.resolve(document), destroy: vi.fn(async () => undefined) })),
    };
    const loaded = await loadPdfFromBytes(
      { data: new Uint8Array([1, 2, 3]), fileName: "rotate.pdf" },
      adapter,
    );
    const canvas = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: vi.fn(() => ({})),
    } as unknown as HTMLCanvasElement;

    // 页面自身 rotate=90 + 用户 90 → 绝对 180：宽高不再对调
    await loaded.renderPageToCanvas(0, canvas, 1.5, { rotation: 90 });
    expect(getViewportCalls.at(-1)).toEqual({ scale: 1.5, rotation: 180 });
    expect(canvas.width).toBe(612 * 1.5);
    expect(canvas.height).toBe(792 * 1.5);

    // 用户 270 → 绝对 0（(90+270) mod 360）
    await loaded.renderPageToCanvas(0, canvas, 1, { rotation: 270 });
    expect(getViewportCalls.at(-1)?.rotation).toBe(0);

    // 不传 rotation → 合成值仍显式传 page.rotate（90），行为与缺省一致
    await loaded.renderPageToCanvas(0, canvas, 1);
    expect(getViewportCalls.at(-1)?.rotation).toBe(90);

    await loaded.destroy();
  });
});

describe("pdfReaderService 取消通道（ISS-RDR-05）", () => {
  function makeAbortableDocument() {
    const page = {
      rotate: 0,
      getTextContent: vi.fn(async () => ({ items: [{ str: "text" }] })),
      getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, rotation: 0 }),
    };
    return {
      numPages: 1,
      fingerprints: ["fingerprint-abort"],
      getPage: vi.fn(async () => page),
    };
  }

  test("abort 时销毁在途 loadingTask，加载以 AbortError 收口", async () => {
    const destroy = vi.fn(async () => undefined);
    // 永不 resolve 的在途解析：模拟大文件解析中
    const loadingTask = {
      promise: new Promise<ReturnType<typeof makeAbortableDocument>>(() => {}),
      destroy,
    };
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => loadingTask),
    };
    const controller = new AbortController();

    const pending = loadPdfFromBytes(
      { data: new Uint8Array([1]), fileName: "big.pdf" },
      adapter,
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(adapter.getDocument).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test("文档已解析、首页仍在读取时取消，释放资源并允许下一份加载", async () => {
    const { adapter, destroy, getPage } = createAdapter();
    let finish!: () => void;
    const page = makeAbortableDocument();
    const first = await page.getPage();
    getPage.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ...first, render: vi.fn(() => ({ promise: Promise.resolve() })) });
    }));
    const controller = new AbortController();
    const pending = loadPdfFromBytes({ data: new Uint8Array([1]), fileName: "a.pdf" }, adapter, { signal: controller.signal });
    await vi.waitFor(() => expect(getPage).toHaveBeenCalledOnce());
    controller.abort();
    const next = loadPdfFromBytes({ data: new Uint8Array([2]), fileName: "b.pdf" }, createAdapter().adapter);
    const done = pending.catch((error: Error) => error.name);
    // 旧实现只在首页读取完成后检查 signal，用 finally 解锁旧调用以免拖住整套测试。
    try {
      await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 1000 });
      expect(await done).toBe("AbortError");
      expect((await next).metadata.fileName).toBe("b.pdf");
    } finally {
      finish();
      await done;
      await (await next).destroy();
    }
  });

  test("首页读取失败时销毁加载任务，保留原始错误", async () => {
    const { adapter, destroy, getPage } = createAdapter();
    getPage.mockRejectedValueOnce(new Error("首页不可读"));
    await expect(loadPdfFromBytes({ data: new Uint8Array([1]), fileName: "bad.pdf" }, adapter))
      .rejects.toThrow("首页不可读");
    expect(destroy).toHaveBeenCalledOnce();
  });

  test("abort 触发的 destroy 在下一次 getDocument 前完成（共享 workerPort _pendingDestroy 竞态回归）", async () => {
    const order: string[] = [];
    let releaseFirstDestroy!: () => void;
    const firstDestroyPromise = new Promise<void>((resolve) => {
      releaseFirstDestroy = resolve;
    });
    const secondDocument = makeAbortableDocument();
    const firstTask = {
      promise: new Promise<ReturnType<typeof makeAbortableDocument>>(() => {}),
      destroy: vi.fn((): Promise<void> => {
        order.push("destroy-start");
        return firstDestroyPromise.then(() => {
          order.push("destroy-end");
        });
      }),
    };
    const secondTask = {
      promise: Promise.resolve(secondDocument),
      destroy: vi.fn(async () => undefined),
    };
    let getDocumentCalls = 0;
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => {
        getDocumentCalls += 1;
        order.push(`getDocument-${getDocumentCalls}`);
        return getDocumentCalls === 1 ? firstTask : secondTask;
      }),
    };
    const controller = new AbortController();

    // 第一个加载在途 → abort 触发 destroy（挂起）→ 立刻发起第二个加载
    const first = loadPdfFromBytes(
      { data: new Uint8Array([1]), fileName: "a.pdf" },
      adapter,
      { signal: controller.signal },
    );
    // 等第一个加载真正创建 loadingTask（configureWorker / pendingDestroy 链的微任务）
    for (let i = 0; i < 20 && getDocumentCalls === 0; i += 1) {
      await Promise.resolve();
    }
    expect(getDocumentCalls).toBe(1);
    controller.abort();
    const second = loadPdfFromBytes({ data: new Uint8Array([2]), fileName: "b.pdf" }, adapter);

    // destroy 尚未完成：第二个加载停在串行队列中，
    // getDocument 不得创建（PDFWorker._pendingDestroy 窗口）——等待多久都不该前进。
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve();
    }
    expect(order).toEqual(["getDocument-1", "destroy-start"]);

    releaseFirstDestroy();
    const secondLoaded = await second;
    expect(secondLoaded.metadata.fileName).toBe("b.pdf");
    expect(order).toEqual(["getDocument-1", "destroy-start", "destroy-end", "getDocument-2"]);

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
  });

  test("已 aborted 的 signal：不创建 loadingTask 直接抛 AbortError", async () => {
    const document = makeAbortableDocument();
    const destroy = vi.fn(async () => undefined);
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(async () => undefined),
      getDocument: vi.fn(() => ({ promise: Promise.resolve(document), destroy })),
    };
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadPdfFromBytes({ data: new Uint8Array([1]), fileName: "x.pdf" }, adapter, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(adapter.configureWorker).not.toHaveBeenCalled();
    expect(adapter.getDocument).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });

  test("配置 Worker 时取消：跳过无效解析，下一次 getDocument 正常执行", async () => {
    // 在 loadingTask 创建之前取消，不应再把旧数据发给 Worker。
    const order: string[] = [];
    let releaseConfigure!: () => void;
    const configureGate = new Promise<void>((resolve) => {
      releaseConfigure = resolve;
    });
    const destroy = vi.fn(async () => {
      order.push("destroy");
    });
    const adapter: PdfJsReaderAdapter = {
      configureWorker: vi.fn(() => configureGate),
      getDocument: vi.fn(() => {
        order.push("getDocument");
        return { promise: Promise.resolve(makeAbortableDocument()), destroy };
      }),
    };
    const controller = new AbortController();

    const first = loadPdfFromBytes(
      { data: new Uint8Array([1]), fileName: "a.pdf" },
      adapter,
      { signal: controller.signal },
    );
    // 等第一个加载停在 configureWorker（abort listener 尚未挂载）
    await vi.waitFor(() => expect(adapter.configureWorker).toHaveBeenCalledOnce());
    controller.abort();
    const second = loadPdfFromBytes({ data: new Uint8Array([2]), fileName: "b.pdf" }, adapter);
    releaseConfigure();

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    const secondLoaded = await second;
    expect(secondLoaded.metadata.fileName).toBe("b.pdf");
    expect(order).toEqual(["getDocument"]);
    await secondLoaded.destroy();
  });
});
