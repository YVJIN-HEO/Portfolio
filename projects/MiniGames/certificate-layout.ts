/** 수료증 문구 치환과 인쇄 영역 검사 */
export type CertificateData = {
  name: string;
  title: string;
  completedAt: string;
  score: string;
};
export type CertificateBound = {
  id: string;
  kind: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
export type CertificateWarning = {
  code: "overlap" | "outside" | "small" | "image-overlap";
  message: string;
  ids: string[];
  severity: "error" | "warning";
};
export const layerNames: Record<string, string> = {
  title: "제목",
  name: "참가자 이름",
  event: "행사명",
  date: "완료 날짜",
  message: "문구",
  organization: "기관명",
  score: "게임 결과",
  logo: "로고",
  stamp: "직인",
};

export function certificateValues(
  data: CertificateData,
): Record<string, string> {
  return {
    name: data.name || "참가자",
    event: data.title,
    score: data.score,
    date: new Intl.DateTimeFormat("ko-KR", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(new Date(data.completedAt)),
  };
}

const intersects = (a: CertificateBound, b: CertificateBound) =>
  a.x + a.width > b.x + 2 &&
  b.x + b.width > a.x + 2 &&
  a.y + a.height > b.y + 2 &&
  b.y + b.height > a.y + 2;

export function checkLayout(
  canvas: Pick<HTMLCanvasElement, "width" | "height">,
  bounds: CertificateBound[],
): CertificateWarning[] {
  const warnings: CertificateWarning[] = [];
  for (const bound of bounds) {
    if (
      bound.x < 0 ||
      bound.y < 0 ||
      bound.x + bound.width > canvas.width ||
      bound.y + bound.height > canvas.height
    ) {
      warnings.push({
        code: "outside",
        message: `${layerNames[bound.kind]}이 문서 밖으로 나갑니다. 위치나 크기를 조정해 주세요.`,
        ids: [bound.id],
        severity: "error",
      });
    }
  }
  for (let i = 0; i < bounds.length; i++)
    for (let j = i + 1; j < bounds.length; j++) {
      const a = bounds[i],
        b = bounds[j];
      if (!intersects(a, b)) continue;
      const artwork = [a.kind, b.kind].some(
        (kind) => kind === "logo" || kind === "stamp",
      );
      warnings.push({
        code: artwork ? "image-overlap" : "overlap",
        ids: [a.id, b.id],
        message: artwork
          ? `${layerNames[a.kind]}·${layerNames[b.kind]}이 겹칩니다. 의도한 배치인지 확인해 주세요.`
          : `${layerNames[a.kind]}·${layerNames[b.kind]}이 겹칩니다. 항목을 이동해 주세요.`,
        severity: artwork ? "warning" : "error",
      });
    }
  return warnings;
}
