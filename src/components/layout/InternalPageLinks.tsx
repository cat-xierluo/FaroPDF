import { useEffect, useState } from "react";
import type { InternalPageLink, ReadPageLinks } from "../../modules/reader/internalPageLinks";
import { rotateRectToRotation } from "../../modules/reader/pageGeometry";
import type { PageRotation, PdfPageViewport } from "../../shared/pdf/types";

interface Props {
  pageIndex: number;
  read: ReadPageLinks;
  viewport: PdfPageViewport;
  rotation: PageRotation;
  zoom: number;
  onNavigate: (pageNumber: number) => void;
}

export function InternalPageLinks({ pageIndex, read, viewport, rotation, zoom, onNavigate }: Props) {
  const [links, setLinks] = useState<InternalPageLink[]>([]);
  useEffect(() => {
    const task = new AbortController();
    read(pageIndex, task.signal).then((result) => {
      if (!task.signal.aborted && result.length) setLinks(result);
    }).catch(() => {
      // 链接是可选导航层。解析失败仍可阅读、搜索和手动跳页。
    });
    return () => task.abort();
  }, [pageIndex, read]);

  return links.map((link, index) => {
    const rect = rotateRectToRotation(link, viewport.width, viewport.height, rotation);
    const label = "跳到第 " + link.pageNumber + " 页";
    return (
      <button
        type="button"
        className="pdf-page-link"
        aria-label={label}
        title={label}
        key={index}
        style={{
          left: rect.x * zoom, top: rect.y * zoom,
          width: rect.width * zoom, height: rect.height * zoom,
        }}
        onClick={(event) => {
          event.stopPropagation();
          onNavigate(link.pageNumber);
        }}
      />
    );
  });
}
