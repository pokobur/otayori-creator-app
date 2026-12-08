import { QueryClient } from "@tanstack/react-query";

export const spaceQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

export function SafeAreaTopScrim({
  backgroundColor,
}: {
  backgroundColor?: string;
}) {
  return (
    <div
      aria-hidden="true"
      style={{
        height: "env(safe-area-inset-top, 0px)",
        backgroundColor,
      }}
    />
  );
}

export function fileToBase64(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      const dataBase64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      resolve({
        dataBase64,
        mimeType: file.type || "application/octet-stream",
      });
    };
    reader.onerror = () => reject(new Error("ファイルを読み込めませんでした"));
    reader.readAsDataURL(file);
  });
}

type FieldAttr = {
  min?: number;
  max?: number;
  maxLength?: number;
  required?: boolean;
};

const FIELD_MAP = {
  createIssue: {
    year: { min: 2020, max: 2100, required: true },
  },
  updateMemo: {
    text: { maxLength: 500, required: true },
  },
  updatePhotoCaption: {
    caption: { maxLength: 200 },
  },
  addMemo: {
    text: { maxLength: 500, required: true },
  },
  updateIssue: {
    heading: { maxLength: 80 },
    mainText: { maxLength: 20000 },
    noticeText: { maxLength: 5000 },
    requestText: { maxLength: 5000 },
    messageText: { maxLength: 2000 },
    fiscalYear: { maxLength: 40 },
    issueLabel: { maxLength: 40 },
    publishDate: { maxLength: 40 },
  },
  updateEvent: {
    title: { maxLength: 120, required: true },
  },
  updateBirthday: {
    name: { maxLength: 40, required: true },
  },
  updateAiSettings: {
    model: { maxLength: 100, required: true },
    apiKey: { maxLength: 500 },
  },
  updateSettings: {
    facilityName: { maxLength: 60 },
    contactText: { maxLength: 300 },
  },
  addEvent: {
    date: { maxLength: 20, required: true },
    title: { maxLength: 120, required: true },
  },
  addBirthday: {
    name: { maxLength: 40, required: true },
  },
  createTemplate: {
    name: { maxLength: 60, required: true },
    headerTitle: { maxLength: 80 },
  },
  updateTemplate: {
    name: { maxLength: 60, required: true },
    headerTitle: { maxLength: 80 },
  },
} satisfies Record<string, Record<string, FieldAttr>>;

export function actionFields(): typeof FIELD_MAP {
  return FIELD_MAP;
}
