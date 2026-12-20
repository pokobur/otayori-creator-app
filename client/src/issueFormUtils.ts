import type { Issue } from "./types";

export type NewIssueValidationResult =
  | { ok: true; year: number; month: number }
  | { ok: false; message: string; duplicateIssue: Issue | null };

/** Validates new issue year/month inputs and detects duplicate existing issues. */
export function validateNewIssueInput(
  yearRaw: string,
  monthRaw: string,
  existingIssues: Issue[],
): NewIssueValidationResult {
  const yearTrimmed = yearRaw.trim();
  const monthTrimmed = monthRaw.trim();

  if (!yearTrimmed && !monthTrimmed) {
    return {
      ok: false,
      message:
        "年と月が空です。作りたい号の西暦（例：2026）を入力し、月を選んでください。",
      duplicateIssue: null,
    };
  }

  if (!yearTrimmed) {
    return {
      ok: false,
      message: "年が空です。作りたい号の西暦（例：2026）を4桁で入力してください。",
      duplicateIssue: null,
    };
  }

  const yearNum = Number(yearTrimmed);
  if (
    !/^\d{4}$/.test(yearTrimmed) ||
    !Number.isInteger(yearNum) ||
    yearNum < 2020 ||
    yearNum > 2100
  ) {
    return {
      ok: false,
      message: "年は2020〜2100の西暦（例：2026）を4桁で入力してください。",
      duplicateIssue: null,
    };
  }

  const monthNum = Number(monthTrimmed);
  if (
    !monthTrimmed ||
    !Number.isInteger(monthNum) ||
    monthNum < 1 ||
    monthNum > 12
  ) {
    return {
      ok: false,
      message: "月が空です。1月〜12月から作りたい月を選んでください。",
      duplicateIssue: null,
    };
  }

  const existing =
    existingIssues.find((i) => i.year === yearNum && i.month === monthNum) ??
    null;
  if (existing) {
    return {
      ok: false,
      message: `${yearNum}年${monthNum}月号はすでにあります。下のボタンから既存の号を開くか、別の年月を選んでください。`,
      duplicateIssue: existing,
    };
  }

  return { ok: true, year: yearNum, month: monthNum };
}
