import { getAuth } from "firebase-admin/auth";
import {
  FieldValue,
  getFirestore,
  type DocumentData,
  type UpdateData,
} from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { defineSecret } from "firebase-functions/params";
import Stripe from "stripe";
import { z } from "zod";
import {
  APP_IDENTIFIER,
  APP_PUBLIC_URL,
  DEFAULT_MAIL_FROM,
  buildReminderEmailContent,
  buildTestReminderEmailContent,
  classifyWebhookApp,
  createInitialTrialDoc,
  endOfJstDayMs,
  evaluateBillingAccess,
  isRetryableMailHttpStatus,
  selectReminderMilestone,
  validateSecretPrefix,
  type BillingDoc,
  type BillingPlan,
  type BillingStatus,
  type BillingSummary,
  type ReminderMilestone,
} from "./billingCore.js";

function getDb() {
  return getFirestore();
}

export const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
export const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");
export const STRIPE_PRICE_MONTHLY = defineSecret("STRIPE_PRICE_MONTHLY");
export const STRIPE_PRICE_YEARLY = defineSecret("STRIPE_PRICE_YEARLY");
export const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
export const SMTP_FROM = defineSecret("SMTP_FROM");

const FUNCTION_REGION = "asia-northeast1";
const RESEND_API_URL = "https://api.resend.com/emails";

const GENERIC_STATUS_ERROR =
  "ご利用状況を確認できませんでした。時間をおいて再度お試しください。";
const GENERIC_CHECKOUT_ERROR =
  "お申し込みページの準備に失敗しました。時間をおいて再度お試しください。";
const GENERIC_PORTAL_ERROR =
  "契約管理ページの準備に失敗しました。時間をおいて再度お試しください。";
const GENERIC_TEST_MAIL_ERROR =
  "テストメールの送信に失敗しました。時間をおいて再度お試しください。";

function readSecretStrict(
  secretName: string,
  rawValue: string,
  expectedPrefix: string,
): string | null {
  const res = validateSecretPrefix(rawValue, expectedPrefix);
  if (!res.ok) {
    logger.error("Invalid billing secret configuration", {
      secretName,
      reason: res.reason,
    });
    return null;
  }
  return res.value;
}

const ALLOWED_RETURN_ORIGINS = new Set([
  "https://otayori-creator-app.plyo.blog",
  "https://pokobur.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function resolveReturnOrigin(raw?: string): string {
  if (raw) {
    try {
      const origin = new URL(raw).origin;
      if (ALLOWED_RETURN_ORIGINS.has(origin)) {
        return origin;
      }
    } catch {
      // Fall back to default production origin.
    }
  }
  return "https://otayori-creator-app.plyo.blog";
}

function normalizeBillingStatus(raw: unknown): BillingStatus {
  switch (raw) {
    case "trialing":
    case "active":
    case "past_due":
    case "canceled":
    case "unpaid":
    case "expired":
      return raw;
    default:
      return "trialing";
  }
}

function normalizePlan(raw: unknown): BillingPlan | null {
  return raw === "monthly" || raw === "yearly" ? raw : null;
}

function toBillingDoc(uid: string, raw: Record<string, unknown>, now: number): BillingDoc {
  const trialStartedAt =
    typeof raw.trialStartedAt === "number" && Number.isFinite(raw.trialStartedAt)
      ? raw.trialStartedAt
      : now;
  const trialEndsAt =
    typeof raw.trialEndsAt === "number" && Number.isFinite(raw.trialEndsAt)
      ? raw.trialEndsAt
      : now;
  const reminderRaw =
    raw.reminderSent && typeof raw.reminderSent === "object"
      ? (raw.reminderSent as Record<string, unknown>)
      : {};
  const reminderSent: BillingDoc["reminderSent"] = {};
  if (typeof reminderRaw.d30 === "number") reminderSent.d30 = reminderRaw.d30;
  if (typeof reminderRaw.d7 === "number") reminderSent.d7 = reminderRaw.d7;
  if (typeof reminderRaw.d0 === "number") reminderSent.d0 = reminderRaw.d0;

  return {
    uid,
    email: typeof raw.email === "string" ? raw.email : "",
    status: normalizeBillingStatus(raw.status),
    trialStartedAt,
    trialEndsAt,
    plan: normalizePlan(raw.plan),
    currentPeriodEnd:
      typeof raw.currentPeriodEnd === "number" && Number.isFinite(raw.currentPeriodEnd)
        ? raw.currentPeriodEnd
        : null,
    cancelAtPeriodEnd: Boolean(raw.cancelAtPeriodEnd),
    stripeCustomerId:
      typeof raw.stripeCustomerId === "string" && raw.stripeCustomerId
        ? raw.stripeCustomerId
        : null,
    stripeSubscriptionId:
      typeof raw.stripeSubscriptionId === "string" && raw.stripeSubscriptionId
        ? raw.stripeSubscriptionId
        : null,
    stripePriceId:
      typeof raw.stripePriceId === "string" && raw.stripePriceId
        ? raw.stripePriceId
        : null,
    reminderSent,
    ...(raw.migratedExistingAccount ? { migratedExistingAccount: true } : {}),
    createdAt:
      typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : now,
    updatedAt:
      typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : now,
  };
}

function billingDocRef(uid: string) {
  return getDb().collection("users").doc(uid).collection("billing").doc("status");
}

export async function getExemptUids(): Promise<Set<string>> {
  const snap = await getDb().collection("config").doc("billing").get();
  if (!snap.exists) return new Set<string>();
  const data = snap.data() as { exemptUids?: unknown } | undefined;
  const rawList = Array.isArray(data?.exemptUids) ? data.exemptUids : [];
  const out = new Set<string>();
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      out.add(item.trim());
    }
  }
  return out;
}

async function resolveUserEmail(uid: string, tokenEmail?: string): Promise<string> {
  if (tokenEmail && tokenEmail.trim()) return tokenEmail.trim();
  try {
    const userRecord = await getAuth().getUser(uid);
    return userRecord.email?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function ensureBillingDocForUid(
  uid: string,
  tokenEmail?: string,
): Promise<{ doc: BillingDoc; isExempt: boolean; summary: BillingSummary }> {
  const exemptSet = await getExemptUids();
  const isExempt = exemptSet.has(uid);
  const now = Date.now();
  const ref = billingDocRef(uid);

  const preSnap = await ref.get();
  let emailHint = tokenEmail?.trim() ?? "";
  if (!preSnap.exists && !emailHint) {
    emailHint = await resolveUserEmail(uid, tokenEmail);
  }

  const doc = await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      const initial = createInitialTrialDoc({
        uid,
        email: emailHint,
        nowMs: now,
      });
      tx.set(ref, initial);
      return initial;
    }

    const existing = toBillingDoc(
      uid,
      (snap.data() ?? {}) as Record<string, unknown>,
      now,
    );
    const updates: UpdateData<DocumentData> = {};
    if (tokenEmail && tokenEmail.trim() && existing.email !== tokenEmail.trim()) {
      updates.email = tokenEmail.trim();
      existing.email = tokenEmail.trim();
    }
    if (existing.status === "trialing" && now > existing.trialEndsAt) {
      updates.status = "expired";
      updates.updatedAt = now;
      existing.status = "expired";
      existing.updatedAt = now;
    }
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = now;
      tx.update(ref, updates);
    }
    return existing;
  });

  const summary = evaluateBillingAccess(doc, isExempt, now);
  return { doc, isExempt, summary };
}

export async function requireActiveBilling(
  uid: string,
  tokenEmail?: string,
): Promise<BillingSummary> {
  const { summary } = await ensureBillingDocForUid(uid, tokenEmail);
  if (!summary.accessAllowed) {
    throw new HttpsError(
      "permission-denied",
      "無料トライアルまたは有料プランの有効期限が切れています。有料プランへお申し込みください。",
    );
  }
  return summary;
}

export const ensureBillingAccount = onCall(
  { region: FUNCTION_REGION, cors: true },
  async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "ログインが必要です。");
  }
  try {
    const email =
      typeof request.auth?.token?.email === "string"
        ? request.auth.token.email
        : undefined;
    const { summary } = await ensureBillingDocForUid(uid, email);
    return summary;
  } catch (err) {
    logger.error("ensureBillingAccount failed", {
      uid,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new HttpsError("internal", GENERIC_STATUS_ERROR);
  }
});

function createStripeClientOrNull(): Stripe | null {
  const key = readSecretStrict(
    "STRIPE_SECRET_KEY",
    STRIPE_SECRET_KEY.value(),
    "sk_",
  );
  if (!key) {
    return null;
  }
  return new Stripe(key);
}

function createStripeClientOrThrow(genericError: string): Stripe {
  const client = createStripeClientOrNull();
  if (!client) {
    throw new HttpsError("internal", genericError);
  }
  return client;
}

export const createCheckoutSession = onCall(
  {
    region: FUNCTION_REGION,
    cors: true,
    secrets: [STRIPE_SECRET_KEY, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY],
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "ログインが必要です。");
    }

    try {
      const parsed = z
        .object({
          plan: z.enum(["monthly", "yearly"]),
          returnOrigin: z.string().max(200).optional(),
        })
        .safeParse(request.data ?? {});
      if (!parsed.success) {
        logger.warn("createCheckoutSession invalid request", { uid });
        throw new HttpsError("internal", GENERIC_CHECKOUT_ERROR);
      }

      const monthlyPriceId = readSecretStrict(
        "STRIPE_PRICE_MONTHLY",
        STRIPE_PRICE_MONTHLY.value(),
        "price_",
      );
      const yearlyPriceId = readSecretStrict(
        "STRIPE_PRICE_YEARLY",
        STRIPE_PRICE_YEARLY.value(),
        "price_",
      );
      if (!monthlyPriceId || !yearlyPriceId) {
        throw new HttpsError("internal", GENERIC_CHECKOUT_ERROR);
      }

      const priceId =
        parsed.data.plan === "yearly" ? yearlyPriceId : monthlyPriceId;

      const tokenEmail =
        typeof request.auth?.token?.email === "string"
          ? request.auth.token.email
          : undefined;
      const { doc } = await ensureBillingDocForUid(uid, tokenEmail);
      const email = doc.email || (await resolveUserEmail(uid, tokenEmail));
      const stripe = createStripeClientOrThrow(GENERIC_CHECKOUT_ERROR);

      let customerId = doc.stripeCustomerId;
      if (!customerId) {
        const customer = await stripe.customers.create({
          ...(email ? { email } : {}),
          metadata: {
            firebaseUid: uid,
            app: APP_IDENTIFIER,
          },
        });
        customerId = customer.id;
        await billingDocRef(uid).update({
          stripeCustomerId: customerId,
          ...(email ? { email } : {}),
          updatedAt: Date.now(),
        });
      }

      const origin = resolveReturnOrigin(parsed.data.returnOrigin);
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: customerId,
        line_items: [{ price: priceId, quantity: 1 }],
        client_reference_id: uid,
        locale: "ja",
        allow_promotion_codes: false,
        managed_payments: { enabled: false },
        metadata: {
          firebaseUid: uid,
          plan: parsed.data.plan,
          app: APP_IDENTIFIER,
        },
        subscription_data: {
          metadata: {
            firebaseUid: uid,
            plan: parsed.data.plan,
            app: APP_IDENTIFIER,
          },
        },
        success_url: `${origin}/?billing=success`,
        cancel_url: `${origin}/?billing=cancel`,
      });

      if (!session.url) {
        logger.error("createCheckoutSession missing session url", { uid });
        throw new HttpsError("internal", GENERIC_CHECKOUT_ERROR);
      }
      return { url: session.url };
    } catch (err) {
      logger.error("createCheckoutSession failed", {
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof HttpsError && err.code === "internal") {
        throw err;
      }
      throw new HttpsError("internal", GENERIC_CHECKOUT_ERROR);
    }
  },
);

export const createBillingPortalSession = onCall(
  {
    region: FUNCTION_REGION,
    cors: true,
    secrets: [STRIPE_SECRET_KEY],
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "ログインが必要です。");
    }

    try {
      const parsed = z
        .object({
          returnOrigin: z.string().max(200).optional(),
        })
        .safeParse(request.data ?? {});
      if (!parsed.success) {
        logger.warn("createBillingPortalSession invalid request", { uid });
        throw new HttpsError("internal", GENERIC_PORTAL_ERROR);
      }

      const tokenEmail =
        typeof request.auth?.token?.email === "string"
          ? request.auth.token.email
          : undefined;
      const { doc } = await ensureBillingDocForUid(uid, tokenEmail);
      if (!doc.stripeCustomerId) {
        logger.warn("createBillingPortalSession missing stripeCustomerId", {
          uid,
        });
        throw new HttpsError("internal", GENERIC_PORTAL_ERROR);
      }

      const stripe = createStripeClientOrThrow(GENERIC_PORTAL_ERROR);
      const origin = resolveReturnOrigin(parsed.data.returnOrigin);
      const portal = await stripe.billingPortal.sessions.create({
        customer: doc.stripeCustomerId,
        return_url: `${origin}/?billing=portal_return`,
        locale: "ja",
      });
      return { url: portal.url };
    } catch (err) {
      logger.error("createBillingPortalSession failed", {
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof HttpsError && err.code === "internal") {
        throw err;
      }
      throw new HttpsError("internal", GENERIC_PORTAL_ERROR);
    }
  },
);

function mapStripeSubscriptionStatus(raw: Stripe.Subscription.Status): BillingStatus {
  switch (raw) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
      return "past_due";
    case "unpaid":
      return "unpaid";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    default:
      return "past_due";
  }
}

function extractCurrentPeriodEndMs(sub: Stripe.Subscription): number | null {
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  if (typeof itemEnd === "number" && Number.isFinite(itemEnd)) {
    return itemEnd * 1000;
  }
  const legacyEnd = (sub as unknown as { current_period_end?: unknown })
    .current_period_end;
  if (typeof legacyEnd === "number" && Number.isFinite(legacyEnd)) {
    return legacyEnd * 1000;
  }
  return null;
}

async function resolveUidForCustomer(
  stripe: Stripe,
  customerId: string,
  sub?: Stripe.Subscription,
  explicitUid?: string | null,
): Promise<string | null> {
  if (explicitUid && explicitUid.trim()) return explicitUid.trim();
  const metaUid = sub?.metadata?.firebaseUid;
  if (typeof metaUid === "string" && metaUid.trim()) return metaUid.trim();

  if (customerId) {
    const snap = await getDb()
      .collectionGroup("billing")
      .where("stripeCustomerId", "==", customerId)
      .limit(1)
      .get();
    if (!snap.empty) {
      const parentUser = snap.docs[0]!.ref.parent.parent;
      if (parentUser?.id) return parentUser.id;
    }
    try {
      const cust = await stripe.customers.retrieve(customerId);
      if (!cust.deleted && typeof cust.metadata?.firebaseUid === "string") {
        const custUid = cust.metadata.firebaseUid.trim();
        if (custUid) return custUid;
      }
    } catch (err) {
      logger.warn("resolveUidForCustomer retrieve failed", {
        customerId,
        error: String(err),
      });
    }
  }
  return null;
}

async function syncSubscriptionToFirestore(args: {
  stripe: Stripe;
  subscription: Stripe.Subscription;
  monthlyPriceId: string;
  yearlyPriceId: string;
  explicitUid?: string | null;
}): Promise<void> {
  const { stripe, subscription, monthlyPriceId, yearlyPriceId, explicitUid } = args;
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  const uid = await resolveUidForCustomer(
    stripe,
    customerId,
    subscription,
    explicitUid,
  );
  if (!uid) {
    logger.warn("stripeWebhook could not resolve firebaseUid for subscription", {
      subscriptionId: subscription.id,
      customerId,
    });
    return;
  }

  const priceId = subscription.items?.data?.[0]?.price?.id ?? null;
  let plan: BillingPlan | null = null;
  if (priceId && yearlyPriceId && priceId === yearlyPriceId) {
    plan = "yearly";
  } else if (priceId && monthlyPriceId && priceId === monthlyPriceId) {
    plan = "monthly";
  } else if (subscription.metadata?.plan === "yearly") {
    plan = "yearly";
  } else if (subscription.metadata?.plan === "monthly") {
    plan = "monthly";
  }

  const nextStatus = mapStripeSubscriptionStatus(subscription.status);
  const currentPeriodEnd = extractCurrentPeriodEndMs(subscription);
  const cancelAtPeriodEnd = Boolean(
    subscription.cancel_at_period_end || subscription.cancel_at,
  );
  const now = Date.now();
  const ref = billingDocRef(uid);
  const email = await resolveUserEmail(uid);

  await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      const base = createInitialTrialDoc({ uid, email, nowMs: now });
      tx.set(ref, {
        ...base,
        status: nextStatus,
        plan,
        currentPeriodEnd,
        cancelAtPeriodEnd,
        stripeCustomerId: customerId || null,
        stripeSubscriptionId: subscription.id,
        stripePriceId: priceId,
        updatedAt: now,
      });
      return;
    }

    const patch: UpdateData<DocumentData> = {
      status: nextStatus,
      plan,
      currentPeriodEnd,
      cancelAtPeriodEnd,
      stripeCustomerId: customerId || null,
      stripeSubscriptionId: subscription.id,
      stripePriceId: priceId,
      updatedAt: now,
    };
    if (email) {
      patch.email = email;
    }
    tx.update(ref, patch);
  });
}

function extractSubscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const parentSub = invoice.parent?.subscription_details?.subscription;
  if (typeof parentSub === "string" && parentSub) return parentSub;
  if (parentSub && typeof parentSub === "object" && "id" in parentSub) {
    return String(parentSub.id);
  }
  const legacySub = (
    invoice as unknown as { subscription?: string | { id?: string } | null }
  ).subscription;
  if (typeof legacySub === "string" && legacySub) return legacySub;
  if (legacySub && typeof legacySub === "object" && legacySub.id) {
    return String(legacySub.id);
  }
  return null;
}

async function isOtayoriSubscription(
  stripe: Stripe,
  sub: Stripe.Subscription,
  configuredPriceIds: string[],
  sessionApp?: string | null,
): Promise<boolean> {
  const priceIds = (sub.items?.data ?? []).map((item) => item.price?.id ?? null);
  const subscriptionApp = sub.metadata?.app ?? null;
  const initialMatch = classifyWebhookApp({
    sessionApp,
    subscriptionApp,
    priceIds,
    configuredPriceIds,
  });
  if (initialMatch === "match") return true;
  if (initialMatch === "other_app") return false;

  const productApps: (string | null)[] = [];
  for (const item of sub.items?.data ?? []) {
    const prod = item.price?.product;
    if (!prod) continue;
    if (typeof prod === "string") {
      try {
        const retrieved = await stripe.products.retrieve(prod);
        if (!retrieved.deleted) {
          productApps.push(retrieved.metadata?.app ?? null);
        }
      } catch (err) {
        logger.warn("stripeWebhook product lookup failed", {
          productId: prod,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } else if (!("deleted" in prod && prod.deleted)) {
      productApps.push(prod.metadata?.app ?? null);
    }
  }

  return (
    classifyWebhookApp({
      sessionApp,
      subscriptionApp,
      productApps,
      priceIds,
      configuredPriceIds,
    }) === "match"
  );
}

export const stripeWebhook = onRequest(
  {
    region: FUNCTION_REGION,
    secrets: [
      STRIPE_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET,
      STRIPE_PRICE_MONTHLY,
      STRIPE_PRICE_YEARLY,
    ],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const sig = req.headers["stripe-signature"];
    if (typeof sig !== "string" || !sig) {
      res.status(400).send("Missing stripe-signature");
      return;
    }

    const stripe = createStripeClientOrNull();
    const webhookSecret = readSecretStrict(
      "STRIPE_WEBHOOK_SECRET",
      STRIPE_WEBHOOK_SECRET.value(),
      "whsec_",
    );
    const monthlyPriceId = readSecretStrict(
      "STRIPE_PRICE_MONTHLY",
      STRIPE_PRICE_MONTHLY.value(),
      "price_",
    );
    const yearlyPriceId = readSecretStrict(
      "STRIPE_PRICE_YEARLY",
      STRIPE_PRICE_YEARLY.value(),
      "price_",
    );

    if (!stripe || !webhookSecret || !monthlyPriceId || !yearlyPriceId) {
      res.status(500).send("Internal error");
      return;
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(req.rawBody, sig, webhookSecret);
    } catch (err) {
      logger.warn("stripeWebhook signature verification failed", {
        error: String(err),
      });
      res.status(400).send("Webhook signature verification failed");
      return;
    }

    const eventRef = getDb().collection("stripe_webhook_events").doc(event.id);
    const lockState = await getDb().runTransaction(async (tx) => {
      const snap = await tx.get(eventRef);
      const prevStatus = snap.data()?.status;
      if (snap.exists && (prevStatus === "processed" || prevStatus === "ignored")) {
        return "duplicate" as const;
      }
      tx.set(eventRef, {
        id: event.id,
        type: event.type,
        status: "processing",
        startedAt: Date.now(),
      });
      return "process" as const;
    });

    if (lockState === "duplicate") {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    const configuredPriceIds = [monthlyPriceId, yearlyPriceId];
    let ignored = false;

    try {
      switch (event.type) {
        case "checkout.session.completed": {
          const session = event.data.object as Stripe.Checkout.Session;
          const sessionApp = session.metadata?.app ?? null;
          if (
            typeof sessionApp === "string" &&
            sessionApp.trim() &&
            sessionApp.trim() !== APP_IDENTIFIER
          ) {
            ignored = true;
            break;
          }
          const explicitUid =
            session.client_reference_id || session.metadata?.firebaseUid || null;
          const subId =
            typeof session.subscription === "string"
              ? session.subscription
              : session.subscription?.id ?? null;
          if (!subId) {
            ignored = true;
            break;
          }
          const sub = await stripe.subscriptions.retrieve(subId);
          if (
            !(await isOtayoriSubscription(
              stripe,
              sub,
              configuredPriceIds,
              sessionApp,
            ))
          ) {
            ignored = true;
            break;
          }
          await syncSubscriptionToFirestore({
            stripe,
            subscription: sub,
            monthlyPriceId,
            yearlyPriceId,
            explicitUid,
          });
          break;
        }
        case "customer.subscription.created":
        case "customer.subscription.updated":
        case "customer.subscription.deleted": {
          const sub = event.data.object as Stripe.Subscription;
          if (
            !(await isOtayoriSubscription(stripe, sub, configuredPriceIds))
          ) {
            ignored = true;
            break;
          }
          await syncSubscriptionToFirestore({
            stripe,
            subscription: sub,
            monthlyPriceId,
            yearlyPriceId,
          });
          break;
        }
        case "invoice.paid":
        case "invoice.payment_failed": {
          const invoice = event.data.object as Stripe.Invoice;
          const subId = extractSubscriptionIdFromInvoice(invoice);
          if (!subId) {
            ignored = true;
            break;
          }
          const sub = await stripe.subscriptions.retrieve(subId);
          if (
            !(await isOtayoriSubscription(stripe, sub, configuredPriceIds))
          ) {
            ignored = true;
            break;
          }
          await syncSubscriptionToFirestore({
            stripe,
            subscription: sub,
            monthlyPriceId,
            yearlyPriceId,
          });
          break;
        }
        default:
          ignored = true;
          break;
      }

      if (ignored) {
        await eventRef.set({
          id: event.id,
          type: event.type,
          status: "ignored",
          processedAt: Date.now(),
        });
        res.status(200).json({ received: true, ignored: true });
        return;
      }

      await eventRef.set({
        id: event.id,
        type: event.type,
        status: "processed",
        processedAt: Date.now(),
      });
      res.status(200).json({ received: true });
    } catch (err) {
      logger.error("stripeWebhook processing error", {
        eventId: event.id,
        type: event.type,
        error: String(err),
      });
      await eventRef.set({
        id: event.id,
        type: event.type,
        status: "error",
        errorMessage: err instanceof Error ? err.message : String(err),
        failedAt: Date.now(),
      });
      res.status(500).send("Internal error");
    }
  },
);

async function sendEmailViaResend(args: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  maxAttempts?: number;
}): Promise<{ messageId: string }> {
  const maxAttempts = Math.max(1, args.maxAttempts ?? 3);
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const resp = await fetch(RESEND_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${args.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: args.from,
          to: [args.to],
          subject: args.subject,
          text: args.text,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const bodyText = await resp.text();
      let parsed: { id?: unknown; message?: unknown; name?: unknown } | null = null;
      if (bodyText) {
        try {
          parsed = JSON.parse(bodyText) as {
            id?: unknown;
            message?: unknown;
            name?: unknown;
          };
        } catch {
          parsed = null;
        }
      }

      if (resp.ok) {
        return { messageId: typeof parsed?.id === "string" ? parsed.id : "" };
      }

      const detail =
        typeof parsed?.message === "string"
          ? parsed.message
          : bodyText.slice(0, 300);
      const err = new Error(`Resend HTTP ${resp.status}: ${detail}`);
      lastError = err;

      if (!isRetryableMailHttpStatus(resp.status) || attempt >= maxAttempts) {
        throw err;
      }
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      lastError = e;
      if (attempt >= maxAttempts) {
        throw e;
      }
      // Also avoid retrying non-retryable HTTP errors thrown inside try
      if (e.message.startsWith("Resend HTTP ")) {
        const statusMatch = /^Resend HTTP (\d+):/.exec(e.message);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
        if (statusCode > 0 && !isRetryableMailHttpStatus(statusCode)) {
          throw e;
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }

  throw lastError ?? new Error("Resend delivery failed");
}

export async function runDailyTrialReminderSweep(nowMs = Date.now()): Promise<{
  checked: number;
  expiredMarked: number;
  queuedOrSent: number;
  skippedExempt: number;
  failed: number;
}> {
  const apiKey = readSecretStrict(
    "RESEND_API_KEY",
    RESEND_API_KEY.value(),
    "re_",
  );
  if (!apiKey) {
    return {
      checked: 0,
      expiredMarked: 0,
      queuedOrSent: 0,
      skippedExempt: 0,
      failed: 0,
    };
  }

  const mailFrom = SMTP_FROM.value().trim() || DEFAULT_MAIL_FROM;
  const exemptSet = await getExemptUids();
  const snap = await getDb()
    .collectionGroup("billing")
    .where("status", "==", "trialing")
    .get();

  let checked = 0;
  let expiredMarked = 0;
  let queuedOrSent = 0;
  let skippedExempt = 0;
  let failed = 0;

  for (const docSnap of snap.docs) {
    checked += 1;
    const uid = docSnap.ref.parent.parent?.id;
    if (!uid) continue;

    if (exemptSet.has(uid)) {
      skippedExempt += 1;
      continue;
    }

    const row = toBillingDoc(
      uid,
      docSnap.data() as Record<string, unknown>,
      nowMs,
    );

    if (nowMs > row.trialEndsAt) {
      await docSnap.ref.update({ status: "expired", updatedAt: nowMs });
      expiredMarked += 1;
      continue;
    }

    const milestone = selectReminderMilestone(row, false, nowMs);
    if (!milestone) continue;

    const email = row.email || (await resolveUserEmail(uid));
    if (!email) continue;

    const claimed = await getDb().runTransaction(async (tx) => {
      const latestSnap = await tx.get(docSnap.ref);
      if (!latestSnap.exists) return false;
      const latest = toBillingDoc(
        uid,
        latestSnap.data() as Record<string, unknown>,
        nowMs,
      );
      if (latest.status !== "trialing" || latest.reminderSent?.[milestone]) {
        return false;
      }
      tx.update(docSnap.ref, {
        [`reminderSent.${milestone}`]: nowMs,
        updatedAt: nowMs,
      });
      return true;
    });

    if (!claimed) continue;

    const mail = buildReminderEmailContent(milestone, row.trialEndsAt, APP_PUBLIC_URL);
    const queueRef = getDb()
      .collection("billing_mail_queue")
      .doc(`${uid}_${milestone}`);

    try {
      const { messageId } = await sendEmailViaResend({
        apiKey,
        from: mailFrom,
        to: email,
        subject: mail.subject,
        text: mail.text,
      });
      await queueRef.set({
        uid,
        email,
        milestone,
        subject: mail.subject,
        status: "sent",
        provider: "resend",
        messageId,
        trialEndsAt: row.trialEndsAt,
        sentAt: Date.now(),
      });
      queuedOrSent += 1;
    } catch (err) {
      failed += 1;
      logger.error("sendTrialReminderEmails delivery failed", {
        uid,
        milestone,
        error: err instanceof Error ? err.message : String(err),
      });
      await docSnap.ref.update({
        [`reminderSent.${milestone}`]: FieldValue.delete(),
        updatedAt: Date.now(),
      });
      await queueRef.set({
        uid,
        email,
        milestone,
        subject: mail.subject,
        status: "failed",
        provider: "resend",
        errorMessage: err instanceof Error ? err.message : String(err),
        trialEndsAt: row.trialEndsAt,
        failedAt: Date.now(),
      });
    }
  }

  return { checked, expiredMarked, queuedOrSent, skippedExempt, failed };
}

export const sendTrialReminderEmails = onSchedule(
  {
    region: FUNCTION_REGION,
    schedule: "0 9 * * *",
    timeZone: "Asia/Tokyo",
    secrets: [RESEND_API_KEY, SMTP_FROM],
  },
  async () => {
    const stats = await runDailyTrialReminderSweep(Date.now());
    logger.info("Daily trial reminder sweep finished", stats);
  },
);

export const sendTestReminderEmail = onCall(
  {
    region: FUNCTION_REGION,
    cors: true,
    secrets: [RESEND_API_KEY, SMTP_FROM],
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "ログインが必要です。");
    }

    const exemptSet = await getExemptUids();
    if (!exemptSet.has(uid)) {
      throw new HttpsError("permission-denied", "この機能は利用できません。");
    }

    try {
      const parsed = z
        .object({
          toEmail: z.preprocess(
            (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
            z.string().trim().email().max(200).optional(),
          ),
          milestone: z.enum(["d30", "d7", "d0"]).optional(),
        })
        .safeParse(request.data ?? {});
      if (!parsed.success) {
        logger.warn("sendTestReminderEmail invalid request", { uid });
        throw new HttpsError("internal", GENERIC_TEST_MAIL_ERROR);
      }

      const apiKey = readSecretStrict(
        "RESEND_API_KEY",
        RESEND_API_KEY.value(),
        "re_",
      );
      if (!apiKey) {
        throw new HttpsError("internal", GENERIC_TEST_MAIL_ERROR);
      }

      const tokenEmail =
        typeof request.auth?.token?.email === "string"
          ? request.auth.token.email
          : undefined;
      const toEmail =
        parsed.data.toEmail || (await resolveUserEmail(uid, tokenEmail));
      if (!toEmail) {
        logger.warn("sendTestReminderEmail missing recipient email", { uid });
        throw new HttpsError("internal", GENERIC_TEST_MAIL_ERROR);
      }

      const milestone: ReminderMilestone = parsed.data.milestone ?? "d7";
      const now = Date.now();
      const offsetDays = milestone === "d30" ? 30 : milestone === "d7" ? 7 : 0;
      const syntheticEndsAt = endOfJstDayMs(now + offsetDays * 86_400_000);
      const mailFrom = SMTP_FROM.value().trim() || DEFAULT_MAIL_FROM;
      const mail = buildTestReminderEmailContent(
        milestone,
        syntheticEndsAt,
        APP_PUBLIC_URL,
      );

      const { messageId } = await sendEmailViaResend({
        apiKey,
        from: mailFrom,
        to: toEmail,
        subject: mail.subject,
        text: mail.text,
        maxAttempts: 2,
      });

      logger.info("sendTestReminderEmail sent", { uid, milestone, messageId });
      return { ok: true as const, messageId, milestone };
    } catch (err) {
      logger.error("sendTestReminderEmail failed", {
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof HttpsError && err.code === "internal") {
        throw err;
      }
      throw new HttpsError("internal", GENERIC_TEST_MAIL_ERROR);
    }
  },
);
