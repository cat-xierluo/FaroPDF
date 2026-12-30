export function compareReleaseVersions(left: string, right: string): number {
  const a = left.split(".").map(Number), b = right.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

export function shouldShowReleaseLog(previous: string | undefined, current: string, enabled: boolean): boolean {
  return enabled && !!previous && compareReleaseVersions(previous, current) < 0;
}

export async function loadReleaseLog(version: string): Promise<File> {
  const response = await fetch("/release-log.pdf");
  if (!response.ok) throw new Error("未找到本版本的更新简报");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("版本简报格式不正确");
  return new File([bytes], "索拉里斯星·值班记录 v" + version + ".pdf", { type: "application/pdf" });
}
