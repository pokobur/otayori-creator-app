import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  LogOut,
  Mail,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api } from "./api";
import { subscribeBillingDoc } from "./firebaseApi";
import { LegalLinks } from "./LegalLinks";
import { SafeAreaTopScrim } from "./sdk";
import type { BillingPlan, BillingSummary } from "./types";

export type BillingActions = {
  startCheckout: (plan: BillingPlan) => Promise<void>;
  openPortal: () => Promise<void>;
  refreshBilling: () => Promise<void>;
  busyAction: "monthly" | "yearly" | "portal" | null;
  billingActionError: string | null;
};

export function formatBillingDate(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "未設定";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(new Date(ms));
}

function PlanCards({
  busyAction,
  onSelectPlan,
  compact = false,
}: {
  busyAction: BillingActions["busyAction"];
  onSelectPlan: (plan: BillingPlan) => void;
  compact?: boolean;
}) {
  return (
    <div
      className={`grid grid-cols-1 gap-3 ${compact ? "sm:grid-cols-2" : "sm:grid-cols-2"}`}
    >
      <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div>
          <p className="text-xs font-bold text-[var(--dim)]">毎月お支払い</p>
          <p className="font-display mt-0.5 text-lg font-black text-[var(--text)]">
            月額プラン
          </p>
          <p className="mt-1 text-2xl font-black text-[var(--accent-strong)]">
            1,400円
            <span className="ml-1 text-xs font-bold text-[var(--dim)]">
              ／月・1施設（税込）
            </span>
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
            いつでも解約でき、解約後も当月の満了日までそのまま使えます。
          </p>
        </div>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => onSelectPlan("monthly")}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-4 py-2.5 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
        >
          <CreditCard size={16} />
          {busyAction === "monthly" ? "決済画面を開いています…" : "月額プランで申し込む"}
        </button>
      </div>

      <div className="flex flex-col justify-between gap-3 rounded-2xl border-2 border-[var(--accent)] bg-[var(--accent-soft)]/50 p-4">
        <div>
          <span className="inline-block rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-bold text-white">
            年間契約でお得（約34%OFF）
          </span>
          <p className="font-display mt-1 text-lg font-black text-[var(--text)]">
            年間プラン
          </p>
          <p className="mt-1 text-2xl font-black text-[var(--accent-strong)]">
            11,000円
            <span className="ml-1 text-xs font-bold text-[var(--dim)]">
              ／年・1施設（税込）
            </span>
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
            1か月あたり約917円（税込）。年度単位でのご利用におすすめです。
          </p>
        </div>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => onSelectPlan("yearly")}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
        >
          <CreditCard size={16} />
          {busyAction === "yearly" ? "決済画面を開いています…" : "年間プランで申し込む"}
        </button>
      </div>
    </div>
  );
}

export function BillingBanner({
  billing,
  onGoBillingSettings,
  onOpenPortal,
  busyAction,
}: {
  billing: BillingSummary;
  onGoBillingSettings: () => void;
  onOpenPortal: () => void;
  busyAction: BillingActions["busyAction"];
}) {
  if (!billing.showBanner || billing.isExempt || !billing.bannerLevel) {
    return null;
  }

  if (billing.bannerLevel === "past_due") {
    return (
      <div
        role="status"
        className="mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--warn)] bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--text)]"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--warn)]" />
          <p className="font-bold leading-relaxed">
            お支払いの確認ができませんでした（再試行中も引き続きご利用いただけます）。カード情報をご確認ください。
          </p>
        </div>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={onOpenPortal}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--warn)] px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
        >
          <ExternalLink size={14} />
          {busyAction === "portal" ? "開いています…" : "お支払い方法を更新"}
        </button>
      </div>
    );
  }

  if (billing.bannerLevel === "cancel_scheduled") {
    return (
      <div
        role="status"
        className="mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--apricot-soft)] px-4 py-3 text-sm text-[var(--text)]"
      >
        <p className="font-bold leading-relaxed">
          ご契約は解約予約済みです（満了日：{formatBillingDate(billing.currentPeriodEnd)} まで利用可能／翌日から停止）。
        </p>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={onOpenPortal}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-bold text-[var(--text)] disabled:opacity-50"
        >
          <ExternalLink size={14} />
          {busyAction === "portal" ? "開いています…" : "契約管理（Stripe）"}
        </button>
      </div>
    );
  }

  const urgent =
    billing.bannerLevel === "trial_today" || billing.bannerLevel === "trial_7d";
  const endDate = formatBillingDate(billing.trialEndsAt);
  const message =
    billing.bannerLevel === "trial_today"
      ? `本日（${endDate}）で無料トライアル期間が終了します。継続利用には有料プランへのお申し込みが必要です。`
      : `無料トライアル終了まであと${billing.daysRemaining}日です（終了日：${endDate}）。`;

  return (
    <div
      role="status"
      className={`mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm text-[var(--text)] ${
        urgent
          ? "border-[var(--warn)] bg-[var(--apricot-soft)]"
          : "border-[var(--accent)]/40 bg-[var(--accent-soft)]"
      }`}
    >
      <div className="flex items-start gap-2.5">
        <Sparkles
          size={18}
          className={`mt-0.5 shrink-0 ${urgent ? "text-[var(--warn)]" : "text-[var(--accent)]"}`}
        />
        <p className="font-bold leading-relaxed">{message}</p>
      </div>
      <button
        type="button"
        onClick={onGoBillingSettings}
        className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold text-white ${
          urgent ? "bg-[var(--warn)]" : "bg-[var(--accent)]"
        }`}
      >
        プランを確認・申し込む
      </button>
    </div>
  );
}

function DevTestReminderMailBox() {
  const [toEmail, setToEmail] = useState("");
  const [milestone, setMilestone] = useState<"d30" | "d7" | "d0">("d7");
  const [sending, setSending] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSend = async () => {
    setErrorMsg(null);
    setResultMsg(null);
    setSending(true);
    try {
      const trimmed = toEmail.trim();
      const res = await api.sendTestReminderEmail({
        ...(trimmed ? { toEmail: trimmed } : {}),
        milestone,
      });
      setResultMsg(
        `テストメールを送信しました（種別: ${res.milestone}${res.messageId ? ` / 受付ID: ${res.messageId}` : ""}）。受信トレイをご確認ください。`,
      );
    } catch {
      setErrorMsg(
        "テストメールの送信に失敗しました。宛先アドレスや設定をご確認ください。",
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface-alt)]/60 p-4 text-xs">
      <div className="flex items-center gap-1.5 font-bold text-[var(--text)]">
        <Mail size={15} className="text-[var(--accent)]" />
        <span>開発者向け：案内メールテスト送信（Resend）</span>
      </div>
      <p className="mt-1 leading-relaxed text-[var(--dim)]">
        開発者免除アカウント専用です。任意の宛先へトライアル終了案内メールを1通テスト送信します（課金状態や送信済みフラグは変更しません）。
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <input
          type="email"
          value={toEmail}
          onChange={(e) => setToEmail(e.target.value)}
          placeholder="確認用メールアドレス（空欄でログイン中メール）"
          aria-label="テスト送信先のメールアドレス"
          className="min-w-[220px] flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm text-[var(--text)]"
        />
        <select
          aria-label="案内メールの種別"
          value={milestone}
          onChange={(e) =>
            setMilestone(e.target.value as "d30" | "d7" | "d0")
          }
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm text-[var(--text)]"
        >
          <option value="d30">30日前案内</option>
          <option value="d7">7日前案内</option>
          <option value="d0">当日案内</option>
        </select>
        <button
          type="button"
          disabled={sending}
          onClick={() => void handleSend()}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--accent)] px-3.5 py-1.5 text-sm font-bold text-white disabled:opacity-50"
        >
          <Mail size={14} />
          {sending ? "送信中…" : "テストメールを送信"}
        </button>
      </div>
      {resultMsg && (
        <p role="status" className="mt-2 font-bold text-[var(--accent)]">
          {resultMsg}
        </p>
      )}
      {errorMsg && (
        <p role="alert" className="mt-2 font-bold text-[var(--warn)]">
          {errorMsg}
        </p>
      )}
    </div>
  );
}

export function BillingSettingsSection({
  billing,
  actions,
}: {
  billing: BillingSummary;
  actions: BillingActions;
}) {
  const statusLabel = billing.isExempt
    ? "開発者免除アカウント（常時利用可能）"
    : billing.effectiveStatus === "active"
      ? billing.cancelAtPeriodEnd
        ? "有料プラン契約中（解約予約済み）"
        : "有料プラン契約中"
      : billing.effectiveStatus === "past_due"
        ? "お支払い再試行中（利用継続中）"
        : "無料トライアル中";

  const planLabel =
    billing.plan === "yearly"
      ? "年間プラン（11,000円／年・税込）"
      : billing.plan === "monthly"
        ? "月額プラン（1,400円／月・税込）"
        : null;

  return (
    <section
      id="billing-settings"
      className="flex flex-col gap-3 border-t border-[var(--border)] pt-5"
    >
      <h2 className="font-display text-lg font-bold text-[var(--text)]">
        ご利用プラン・お支払い
      </h2>

      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {billing.isExempt ? (
            <ShieldCheck size={18} className="text-[var(--accent)]" />
          ) : (
            <CheckCircle2 size={18} className="text-[var(--accent)]" />
          )}
          <span className="font-bold text-[var(--text)]">{statusLabel}</span>
          {planLabel && (
            <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-bold text-[var(--accent)]">
              {planLabel}
            </span>
          )}
        </div>

        {billing.isExempt ? (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            このアカウントは開発者免除設定により、トライアル期限や課金状態に関わらず常時ご利用いただけます（案内バナー・案内メールの対象外です）。
          </p>
        ) : billing.effectiveStatus === "trialing" ? (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            無料トライアル期間：{formatBillingDate(billing.trialStartedAt)} 〜{" "}
            {formatBillingDate(billing.trialEndsAt)}（残り {billing.daysRemaining} 日）。トライアル終了後もそのまま利用を続ける場合は、下のプランからお申し込みください。
          </p>
        ) : (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            {billing.cancelAtPeriodEnd
              ? `満了日（${formatBillingDate(billing.currentPeriodEnd)}）まで引き続きご利用いただけます。翌日以降は利用停止画面へ切り替わります。`
              : `次回更新日（支払済み期間の満了日）：${formatBillingDate(billing.currentPeriodEnd)}`}
          </p>
        )}
      </div>

      {!billing.isExempt &&
        (billing.effectiveStatus === "active" ||
          billing.effectiveStatus === "past_due") &&
        billing.hasStripeCustomer && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={actions.busyAction !== null}
              onClick={() => void actions.openPortal()}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              <ExternalLink size={16} />
              {actions.busyAction === "portal"
                ? "Stripe管理画面を開いています…"
                : "解約・カード変更・請求書確認（Stripe）"}
            </button>
          </div>
        )}

      {!billing.isExempt && billing.effectiveStatus === "trialing" && (
        <PlanCards
          compact
          busyAction={actions.busyAction}
          onSelectPlan={(plan) => void actions.startCheckout(plan)}
        />
      )}

      {billing.isExempt && <DevTestReminderMailBox />}

      {actions.billingActionError && (
        <p role="alert" className="text-sm font-bold text-[var(--warn)]">
          {actions.billingActionError}
        </p>
      )}
      <LegalLinks className="pt-1" />
    </section>
  );
}

function BillingSuspendedScreen({
  userEmail,
  billing,
  actions,
  onLogout,
}: {
  userEmail: string;
  billing: BillingSummary;
  actions: BillingActions;
  onLogout: () => Promise<void>;
}) {
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const reasonText =
    billing.suspendReason === "canceled"
      ? `有料プランのご契約期間（${formatBillingDate(billing.currentPeriodEnd)}）が満了しました。`
      : billing.suspendReason === "unpaid"
        ? "お支払いの再試行が完了しなかったため、現在ご利用を停止しています。"
        : `6か月間の無料トライアル期間（${formatBillingDate(billing.trialEndsAt)}）が終了しました。`;

  const handleExportBackup = async () => {
    setExportError(null);
    setExportMessage(null);
    setExporting(true);
    try {
      const payload = await api.exportBackup({});
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const d = new Date();
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      const a = document.createElement("a");
      a.href = url;
      a.download = `おたよりバックアップ_${yyyy}-${mm}-${dd}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setExportMessage("バックアップファイルをダウンロードしました。");
    } catch {
      setExportError("バックアップの書き出しに失敗しました。");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--surface)" />
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-5 px-4 py-8">
        <section className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--apricot-soft)] text-[var(--warn)]">
              <AlertTriangle size={22} />
            </span>
            <div>
              <h1 className="font-display text-xl font-black text-[var(--text)]">
                現在ご利用が停止されています
              </h1>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                {reasonText}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                これまで作成したおたより・写真・テンプレートなどのデータはそのまま保持されています。有料プランへお申し込みいただくと、すぐに続きからご利用いただけます。
              </p>
            </div>
          </div>

          <div className="mt-4 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-xs text-[var(--dim)]">
            ログイン中のアカウント：<span className="font-bold text-[var(--text)]">{userEmail}</span>
          </div>

          <div className="mt-5">
            <h2 className="font-display mb-3 text-base font-bold text-[var(--text)]">
              1. 有料プランを申し込んで利用を再開する
            </h2>
            <PlanCards
              busyAction={actions.busyAction}
              onSelectPlan={(plan) => void actions.startCheckout(plan)}
            />
            {billing.isExempt && <DevTestReminderMailBox />}

      {actions.billingActionError && (
              <p role="alert" className="mt-3 text-sm font-bold text-[var(--warn)]">
                {actions.billingActionError}
              </p>
            )}
            <LegalLinks
              prefixText="お申し込みの前にご確認ください："
              className="mt-3"
            />
          </div>

          <div className="mt-6 flex flex-col gap-3 border-t border-[var(--border)] pt-5">
            <h2 className="font-display text-base font-bold text-[var(--text)]">
              2. データのバックアップ書き出し・ログアウト
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportBackup()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
              >
                <Download size={16} />
                {exporting ? "作成中…" : "バックアップをダウンロード"}
              </button>
              <button
                type="button"
                onClick={() => void onLogout()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-2 text-sm font-bold text-[var(--text)]"
              >
                <LogOut size={16} />
                ログアウト
              </button>
            </div>
            {exportMessage && (
              <p role="status" className="text-sm font-bold text-[var(--accent)]">
                {exportMessage}
              </p>
            )}
            {exportError && (
              <p role="alert" className="text-sm font-bold text-[var(--warn)]">
                {exportError}
              </p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

export function BillingGate({
  userUid,
  userEmail,
  onLogout,
  children,
}: {
  userUid: string;
  userEmail: string;
  onLogout: () => Promise<void>;
  children: (billing: BillingSummary, actions: BillingActions) => ReactNode;
}) {
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] =
    useState<BillingActions["busyAction"]>(null);
  const [billingActionError, setBillingActionError] = useState<string | null>(
    null,
  );
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);

  const refreshBilling = useCallback(async () => {
    try {
      setLoadError(null);
      const summary = await api.ensureBillingAccount();
      setBilling(summary);
    } catch {
      setLoadError("利用状況を確認できませんでした。時間をおいて再度お試しください。");
    }
  }, []);

  useEffect(() => {
    setBilling(null);
    setLoadError(null);
    void refreshBilling();
    const unsub = subscribeBillingDoc(userUid, () => {
      void refreshBilling();
    });
    return () => unsub();
  }, [userUid, refreshBilling]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("billing");
    if (!state) return;
    if (state === "success") {
      setCheckoutNotice(
        "お申し込みありがとうございます。ご契約状態を反映しています…",
      );
      const t1 = window.setTimeout(() => void refreshBilling(), 1500);
      const t2 = window.setTimeout(() => {
        void refreshBilling();
        setCheckoutNotice(null);
      }, 6000);
      params.delete("billing");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    if (state === "portal_return") {
      void refreshBilling();
    }
    params.delete("billing");
    const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
  }, [refreshBilling]);

  const startCheckout = useCallback(async (plan: BillingPlan) => {
    setBillingActionError(null);
    setBusyAction(plan);
    try {
      const res = await api.createCheckoutSession({
        plan,
        returnOrigin: window.location.origin,
      });
      window.location.assign(res.url);
    } catch {
      setBillingActionError(
        "お申し込みページを開けませんでした。時間をおいて再度お試しください。",
      );
      setBusyAction(null);
    }
  }, []);

  const openPortal = useCallback(async () => {
    setBillingActionError(null);
    setBusyAction("portal");
    try {
      const res = await api.createBillingPortalSession({
        returnOrigin: window.location.origin,
      });
      window.location.assign(res.url);
    } catch {
      setBillingActionError(
        "契約管理ページを開けませんでした。時間をおいて再度お試しください。",
      );
      setBusyAction(null);
    }
  }, []);

  const actions: BillingActions = {
    startCheckout,
    openPortal,
    refreshBilling,
    busyAction,
    billingActionError,
  };

  if (loadError) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
          <p role="alert" className="text-sm font-bold text-[var(--warn)]">
            {loadError}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void refreshBilling()}
              className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white"
            >
              再読み込み
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold"
            >
              ログアウト
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!billing) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="flex min-h-screen items-center justify-center px-4">
          <p className="text-sm font-bold text-[var(--dim)]">
            ご利用状況を確認しています…
          </p>
        </div>
      </div>
    );
  }

  if (!billing.accessAllowed) {
    return (
      <>
        {checkoutNotice && (
          <div
            role="status"
            className="bg-[var(--accent)] px-4 py-2 text-center text-xs font-bold text-white"
          >
            {checkoutNotice}
          </div>
        )}
        <BillingSuspendedScreen
          userEmail={userEmail}
          billing={billing}
          actions={actions}
          onLogout={onLogout}
        />
      </>
    );
  }

  return (
    <>
      {checkoutNotice && (
        <div
          role="status"
          className="bg-[var(--accent)] px-4 py-2 text-center text-xs font-bold text-white"
        >
          {checkoutNotice}
        </div>
      )}
      {children(billing, actions)}
    </>
  );
}
