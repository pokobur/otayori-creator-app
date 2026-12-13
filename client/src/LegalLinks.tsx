export const TERMS_URL = "https://www.plyo.blog/otayori-terms/";
export const PRIVACY_POLICY_URL = "https://www.plyo.blog/otayori-privacy-policy/";

/** External links to the Terms of Service and Privacy Policy (opened in a new tab). */
export function LegalLinks({
  centered = false,
  prefixText,
  className = "",
}: {
  centered?: boolean;
  prefixText?: string;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--dim)] ${
        centered ? "justify-center" : ""
      } ${className}`.trim()}
    >
      {prefixText && <span>{prefixText}</span>}
      <a
        href={TERMS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 transition hover:text-[var(--accent)]"
      >
        利用規約
      </a>
      <span aria-hidden="true">・</span>
      <a
        href={PRIVACY_POLICY_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 transition hover:text-[var(--accent)]"
      >
        プライバシーポリシー
      </a>
    </div>
  );
}
