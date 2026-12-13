import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from "firebase/auth";
import { LogIn, Newspaper, UserPlus } from "lucide-react";
import { auth } from "./firebase";
import { clearPhotoDataUrlCache } from "./firebaseApi";
import { LegalLinks } from "./LegalLinks";
import { SafeAreaTopScrim, spaceQueryClient } from "./sdk";

function formatAuthError(err: unknown): string {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  switch (code) {
    case "auth/invalid-email":
      return "メールアドレスの形式が正しくありません。";
    case "auth/user-disabled":
      return "このアカウントは無効になっています。";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "メールアドレスまたはパスワードが正しくありません。";
    case "auth/email-already-in-use":
      return "このメールアドレスはすでに登録されています。ログインをお試しください。";
    case "auth/weak-password":
      return "パスワードは6文字以上で入力してください。";
    case "auth/too-many-requests":
      return "試行回数が多いため一時的に制限されています。少し時間を置いてからお試しください。";
    case "auth/network-request-failed":
      return "ネットワークに接続できませんでした。通信環境をご確認ください。";
    default:
      return err instanceof Error && err.message
        ? err.message
        : "認証に失敗しました。入力内容を確認してください。";
  }
}

export function AuthGate({
  children,
}: {
  children: (user: User, onLogout: () => Promise<void>) => ReactNode;
}) {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let lastUid: string | null = null;
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      const nextUid = nextUser?.uid ?? null;
      if (lastUid !== nextUid) {
        spaceQueryClient.clear();
        clearPhotoDataUrlCache();
        lastUid = nextUid;
      }
      setUser(nextUser);
      setInitializing(false);
    });
    return () => unsub();
  }, []);

  const handleLogout = async () => {
    spaceQueryClient.clear();
    clearPhotoDataUrlCache();
    await signOut(auth);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("メールアドレスを入力してください。");
      return;
    }
    if (password.length < 6) {
      setError("パスワードは6文字以上で入力してください。");
      return;
    }
    if (mode === "signup" && password !== passwordConfirm) {
      setError("確認用パスワードが一致していません。");
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "login") {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      } else {
        await createUserWithEmailAndPassword(auth, trimmedEmail, password);
      }
      setPassword("");
      setPasswordConfirm("");
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (initializing) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="flex min-h-screen items-center justify-center px-4">
          <p className="text-sm font-bold text-[var(--dim)]">
            アカウント状態を確認しています…
          </p>
        </div>
      </div>
    );
  }

  if (user) {
    return <>{children(user, handleLogout)}</>;
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
        <div className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[0_12px_36px_rgba(38,36,31,0.08)] sm:p-8">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent)] text-white shadow-sm">
              <Newspaper size={22} />
            </span>
            <div>
              <h1 className="font-display text-xl font-black text-[var(--accent-strong)]">
                おたより工房
              </h1>
              <p className="text-xs font-bold text-[var(--dim)]">
                アカウントごとにデータを安全に保存します
              </p>
            </div>
          </div>

          <div
            className="mt-6 grid grid-cols-2 gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-alt)] p-1"
            role="tablist"
            aria-label="認証モード切替"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-sm font-bold transition ${
                mode === "login"
                  ? "bg-[var(--accent)] text-white"
                  : "text-[var(--dim)]"
              }`}
            >
              <LogIn size={15} /> ログイン
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signup"}
              onClick={() => {
                setMode("signup");
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-sm font-bold transition ${
                mode === "signup"
                  ? "bg-[var(--accent)] text-white"
                  : "text-[var(--dim)]"
              }`}
            >
              <UserPlus size={15} /> 新規登録
            </button>
          </div>

          <form className="mt-5 flex flex-col gap-4" onSubmit={handleSubmit}>
            <label className="flex flex-col gap-1 text-sm font-bold text-[var(--dim)]">
              メールアドレス
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="example@facility.jp"
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base font-normal text-[var(--text)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-bold text-[var(--dim)]">
              パスワード（6文字以上）
              <input
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="6文字以上で入力"
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base font-normal text-[var(--text)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            {mode === "signup" && (
              <label className="flex flex-col gap-1 text-sm font-bold text-[var(--dim)]">
                パスワード（確認用）
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={passwordConfirm}
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                  placeholder="もう一度入力してください"
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base font-normal text-[var(--text)] outline-none focus:border-[var(--accent)]"
                />
              </label>
            )}

            {error && (
              <p
                role="alert"
                className="rounded-[var(--radius)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2.5 text-sm font-bold text-[var(--danger)]"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-bold text-white shadow-[0_4px_14px_rgba(95,158,110,0.3)] transition hover:opacity-95 disabled:opacity-50"
            >
              {submitting
                ? "処理中…"
                : mode === "login"
                  ? "ログインする"
                  : "アカウントを登録して始める"}
            </button>
          </form>

          <p className="mt-5 text-center text-xs leading-relaxed text-[var(--dim)]">
            {mode === "login"
              ? "初めて利用する場合は「新規登録」からアカウントを作成してください。"
              : "登録したアカウントのデータは他のアカウントからは閲覧・編集できません。"}
          </p>
          <LegalLinks
            centered
            className="mt-4 border-t border-[var(--border)] pt-4"
          />
        </div>
      </main>
    </div>
  );
}
