import express from "express";
import path from "path";
import crypto from "crypto";
import {
  verifyAntiSpamSubmission,
  isValidEmailStrict,
  checkDuplicateSubmissionFlood,
  getClientIp,
} from "../antiSpamService.js";
import {
  setSessionCookie,
  signSessionToken,
} from "../middleware/authMiddleware.js";
import { isTwoFactorActiveForUser } from "../twoFactorService.js";
import { saveVaultItem } from "../sqliteDatabase.js";
import {
  generateNewsletterHtml,
  generateNewsletterText,
  prepareNewsletterForDispatch,
} from "../newsletterTemplate.js";
import {
  ensureVapidKeys,
  savePushSubscription,
  removePushSubscription,
  sendPushNotificationToUser,
} from "../pushService.js";
import type { ServerRouteContext } from "../serverContext.js";
import {
  getEffectivePartySettings,
  getEffectiveStripeConfig,
  getEffectiveSmtpConfig,
} from "../partySettingsService.js";

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected || typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(expected.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createMembershipNewsletterPushRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    jwtSecret: JWT_SECRET,
    getStripe,
    getEmailTransporter,
    resolveRequestOrigin,
    sendTransactionalEmail,
    requireAuth,
    requireAdmin,
    requireTreasurerOrAdmin,
    optionalAuth,
    requireNewsletterEnabled,
    newsletterLimiter,
    getSafeUserWithMembership,
    getUnsubscribeToken,
    getActiveNewsletterRecipients,
  } = ctx;

  // Public: Membership Configuration Info
  router.get("/api/membership/config", (req: any, res: any) => {
    const db = getDb();
    const party = getEffectivePartySettings();
    const stripeCfg = getEffectiveStripeConfig();
    const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: `Lidmaatschap ${party.partyName} (1 jaar)`,
      description: `Jaarlijkse partijcontributie voor leden van ${partyLabel}`,
      requirePaymentAtRegistration: true,
      bankIban: party.donationIban,
      bankAccountName: party.donationAccountHolder || party.partyName,
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    };
    res.json({
      enabled: settings.enabled !== false,
      amount: settings.amount || 12.00,
      currency: settings.currency || "eur",
      interval: settings.interval || "year",
      productName: settings.productName || `Lidmaatschap ${party.partyName} (1 jaar)`,
      description: settings.description || "Jaarlijkse contributie voor partijleden",
      requirePaymentAtRegistration: settings.requirePaymentAtRegistration !== false,
      isStripeConfigured: Boolean(stripeCfg.secretKey),
      // Bank transfer & Help Pop-up settings (dynamically managed)
      bankIban: settings.bankIban || party.donationIban,
      bankAccountName: settings.bankAccountName || party.donationAccountHolder || party.partyName,
      manualPaymentAmount: settings.manualPaymentAmount !== undefined ? Number(settings.manualPaymentAmount) : 25.00,
      popupEnabled: settings.popupEnabled !== false,
      popupDelaySeconds: settings.popupDelaySeconds !== undefined ? Number(settings.popupDelaySeconds) : 90,
      popupTitle: settings.popupTitle || "Lukt het lid worden niet?",
      popupText: settings.popupText || "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    });
  });

  // Admin & Treasurer: Membership Settings & Stripe Status
  router.get("/api/admin/membership/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const party = getEffectivePartySettings();
    const stripeCfg = getEffectiveStripeConfig();
    const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: `Lidmaatschap ${party.partyName} (1 jaar)`,
      description: `Jaarlijkse partijcontributie voor leden van ${partyLabel}`,
      requirePaymentAtRegistration: true,
      bankIban: party.donationIban,
      bankAccountName: party.donationAccountHolder || party.partyName,
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    };

    const hasStripeKey = Boolean(stripeCfg.secretKey);
    const hasWebhookSecret = Boolean(stripeCfg.webhookSecret);
    const maskedSecretKey = stripeCfg.secretKey
      ? `${stripeCfg.secretKey.substring(0, 7)}...${stripeCfg.secretKey.slice(-4)}`
      : "";

    // Calculate billing metrics
    const users = db.users || [];
    const paidUsers = users.filter((u: any) => u.billingStatus === "paid");
    const pendingUsers = users.filter((u: any) => u.billingStatus === "pending");
    const exemptUsers = users.filter((u: any) => u.billingStatus === "exempt" || u.role === "admin" || u.role === "penningmeester");
    const totalRevenue = paidUsers.reduce((sum: number, u: any) => sum + (Number(u.paidAmount) || Number(settings.amount) || 12), 0);

    res.json({
      settings,
      stripe: {
        isConfigured: hasStripeKey,
        hasWebhookSecret,
        maskedSecretKey,
        publishableKey: stripeCfg.publishableKey || "",
        source: stripeCfg.source,
        webhookUrl: `${req.protocol}://${req.get("host")}/api/stripe/webhook`
      },
      stats: {
        totalMembers: users.length,
        paidMembers: paidUsers.length,
        pendingMembers: pendingUsers.length,
        exemptMembers: exemptUsers.length,
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        expectedAnnualRevenue: Math.round((users.length * (settings.amount || 12)) * 100) / 100
      }
    });
  });

  router.patch("/api/admin/membership/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const {
      enabled,
      amount,
      currency,
      interval,
      productName,
      description,
      requirePaymentAtRegistration,
      bankIban,
      bankAccountName,
      manualPaymentAmount,
      popupEnabled,
      popupDelaySeconds,
      popupTitle,
      popupText
    } = req.body;
    const db = getDb();
    if (!db.membershipSettings) db.membershipSettings = {};

    if (enabled !== undefined) db.membershipSettings.enabled = Boolean(enabled);
    if (amount !== undefined) db.membershipSettings.amount = Math.max(0, parseFloat(amount) || 0);
    if (currency !== undefined) db.membershipSettings.currency = String(currency).toLowerCase();
    if (interval !== undefined) db.membershipSettings.interval = String(interval);
    if (productName !== undefined) db.membershipSettings.productName = String(productName).trim();
    if (description !== undefined) db.membershipSettings.description = String(description).trim();
    if (requirePaymentAtRegistration !== undefined) db.membershipSettings.requirePaymentAtRegistration = Boolean(requirePaymentAtRegistration);
    
    // Dynamic pop-up & bank transfer fields
    if (bankIban !== undefined) db.membershipSettings.bankIban = String(bankIban).trim().toUpperCase();
    if (bankAccountName !== undefined) db.membershipSettings.bankAccountName = String(bankAccountName).trim();
    if (manualPaymentAmount !== undefined) db.membershipSettings.manualPaymentAmount = Math.max(0, parseFloat(manualPaymentAmount) || 0);
    if (popupEnabled !== undefined) db.membershipSettings.popupEnabled = Boolean(popupEnabled);
    if (popupDelaySeconds !== undefined) db.membershipSettings.popupDelaySeconds = Math.max(5, parseInt(popupDelaySeconds, 10) || 90);
    if (popupTitle !== undefined) db.membershipSettings.popupTitle = String(popupTitle).trim();
    if (popupText !== undefined) db.membershipSettings.popupText = String(popupText).trim();

    db.membershipSettings.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Contributie- en overboekingsinstellingen succesvol opgeslagen", settings: db.membershipSettings });
  });


  // Member Portal: Create Stripe Checkout Session for Pending Member
  router.post("/api/membership/create-checkout-session", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const activeParty = getEffectivePartySettings();
    const activePartyLabel = activeParty.partyShortName
      ? `${activeParty.partyName} (${activeParty.partyShortName})`
      : activeParty.partyName;
    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      productName: `Lidmaatschap ${activeParty.partyName} (1 jaar)`,
      description: `Jaarlijkse partijcontributie voor leden van ${activePartyLabel}`,
    };

    const stripe = getStripe();
    const origin = resolveRequestOrigin(req);

    if (stripe) {
      try {
        const session = await stripe.checkout.sessions.create({
          line_items: [
            {
              price_data: {
                currency: (settings.currency || "eur").toLowerCase(),
                product_data: {
                  name: settings.productName || `Lidmaatschap ${activeParty.partyName} (1 jaar)`,
                  description: settings.description || `Jaarlijkse contributie voor ${user.fullName || user.username}`,
                },
                unit_amount: Math.round((Number(settings.amount) || 12) * 100),
              },
              quantity: 1,
            },
          ],
          mode: "payment",
          customer_email: user.email && user.email.includes("@") ? user.email : undefined,
          client_reference_id: user.id,
          metadata: {
            userId: user.id,
            username: user.username,
            type: "membership_dues",
          },
          success_url: `${origin}/dashboard?payment_success=true&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/dashboard?payment_cancelled=true`,
        });

        user.stripeSessionId = session.id;
        saveDb(db);
        return res.json({ checkoutUrl: session.url, sessionId: session.id });
      } catch (err: any) {
        console.error("Fout bij aanmaken Stripe sessie voor lid:", err.message);
        return res.status(500).json({ error: "Fout bij initialiseren van Stripe: " + err.message });
      }
    } else {
      if (process.env.NODE_ENV === "production") {
        return res.status(503).json({
          error: "Online contributiebetaling is tijdelijk niet beschikbaar. Neem contact op met de penningmeester.",
        });
      }
      const simSessionId = `sim_session_${crypto.randomBytes(16).toString("hex")}`;
      user.stripeSessionId = simSessionId;
      saveVaultItem("users", user);
      return res.json({
        checkoutUrl: `/dashboard?payment_success=true&session_id=${simSessionId}&simulated=true`,
        sessionId: simSessionId,
      });
    }
  });

  // Verify Checkout Session (strict exact sessionId binding, single-use, no production simulation or 2FA bypass)
  router.get("/api/checkout/verify-session", optionalAuth, async (req: any, res: any) => {
    const sessionId = String(req.query.sessionId || "").trim();
    if (!sessionId || sessionId.length < 12 || sessionId.length > 200) {
      return res.status(400).json({ error: "Geen geldig sessie ID opgegeven" });
    }

    const db = getDb();
    // Strictly exact match on stored stripeSessionId — never substring/user-id matching
    const user = (db.users || []).find(
      (u: any) => typeof u.stripeSessionId === "string" && u.stripeSessionId === sessionId
    );
    if (!user || user.isActive === false) {
      return res.status(404).json({ error: "Gebruiker bij deze sessie niet gevonden" });
    }

    const stripe = getStripe();
    let isPaymentValid = false;
    let paymentAmount = db.membershipSettings?.amount || 12;

    if (sessionId.startsWith("sim_session_")) {
      // Simulation only permitted in non-production when Stripe is not configured
      if (process.env.NODE_ENV !== "production" && !stripe) {
        isPaymentValid = true;
      }
    } else if (stripe) {
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        const matchesUser =
          String(session.client_reference_id || "") === String(user.id) ||
          String(session.metadata?.userId || "") === String(user.id);
        if (session.payment_status === "paid" && matchesUser) {
          isPaymentValid = true;
          if (session.amount_total) {
            paymentAmount = session.amount_total / 100;
          }
          if (session.customer) {
            user.stripeCustomerId = session.customer as string;
          }
        }
      } catch (err: any) {
        console.error("Fout bij ophalen Stripe sessie:", err?.message || err);
      }
    }

    if (isPaymentValid) {
      const wasAlreadyPaid = user.billingStatus === "paid";
      user.billingStatus = "paid";
      user.paidAmount = paymentAmount;
      user.paidAt = new Date().toISOString();
      const nextYear = new Date();
      nextYear.setFullYear(nextYear.getFullYear() + 1);
      user.paidUntil = nextYear.toISOString();
      // Single-use: clear stripeSessionId immediately so checkout URLs can never be replayed
      user.stripeSessionId = null;
      saveVaultItem("users", user);

      const safeUser = getSafeUserWithMembership(user);
      const isAlreadyAuthenticatedAsOwner = Boolean(req.user && String(req.user.id) === String(user.id));
      const canIssueInitialPostRegisterSession = !wasAlreadyPaid && !isTwoFactorActiveForUser(user);

      if (isAlreadyAuthenticatedAsOwner || canIssueInitialPostRegisterSession) {
        const token = signSessionToken(user, JWT_SECRET, true);
        setSessionCookie(res, req, token, true, user);
        return res.json({
          success: true,
          message:
            "Betaling succesvol geverifieerd! Uw account wordt conform ons partijreglement 24 uur na registratie geactiveerd als volwaardig lid.",
          user: safeUser,
          token,
        });
      }

      return res.json({
        success: true,
        requiresLogin: true,
        message: "Betaling succesvol geverifieerd! Log in om uw account te openen.",
      });
    }

    return res.status(400).json({ error: "Betaling is nog niet voltooid of niet geldig." });
  });

  // Stripe Webhook Handler for asynchronous events (strict HMAC signature verification required)
  router.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req: any, res: any) => {
    const stripe = getStripe();
    const webhookSecret = (getEffectiveStripeConfig().webhookSecret || "").trim();

    if (!stripe || !webhookSecret) {
      return res.status(503).json({ error: "Stripe webhook verificatie is niet geconfigureerd op deze server." });
    }

    const sig = req.headers["stripe-signature"];
    if (!sig || typeof sig !== "string") {
      return res.status(400).send("Webhook Error: Ontbrekende Stripe handtekening.");
    }

    let event: any;
    try {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err: any) {
      console.error("Webhook signature verification failed:", err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event?.type === "checkout.session.completed") {
      const session = event.data?.object;
      const isPartyDonation =
        session?.metadata?.type === "party_donation" ||
        String(session?.client_reference_id || "").startsWith("don_");

      if (isPartyDonation) {
        const donationId = session?.client_reference_id || session?.metadata?.donationId;
        const db = getDb();
        if (!Array.isArray(db.donations)) db.donations = [];
        const donation = db.donations.find(
          (d: any) =>
            (session?.id && typeof d.stripeSessionId === "string" && d.stripeSessionId === session.id) ||
            (donationId && String(d.id) === String(donationId))
        );
        if (donation && donation.status !== "completed" && session?.payment_status === "paid") {
          donation.status = "completed";
          donation.completedAt = new Date().toISOString();
          if (typeof session.amount_total === "number" && session.amount_total > 0) {
            donation.amount = session.amount_total / 100;
          }
          saveVaultItem("donations", donation);
          saveDb(db);
          console.log(`Donatie ${donation.id} succesvol afgerond via ondertekende Stripe-webhook.`);
        }
      } else {
        const userId = session?.client_reference_id || session?.metadata?.userId;
        if (userId) {
          const db = getDb();
          const user = db.users.find((u: any) => String(u.id) === String(userId));
          if (user && user.isActive !== false) {
            user.billingStatus = "paid";
            user.paidAmount = session.amount_total ? session.amount_total / 100 : (db.membershipSettings?.amount || 12);
            user.paidAt = new Date().toISOString();
            const nextYear = new Date();
            nextYear.setFullYear(nextYear.getFullYear() + 1);
            user.paidUntil = nextYear.toISOString();
            if (session.customer) user.stripeCustomerId = session.customer;
            user.stripeSessionId = null;
            saveVaultItem("users", user);
            console.log(`Lidmaatschap succesvol geactiveerd voor ${user.username} via webhook.`);
          }
        }
      }
    }

    res.json({ received: true });
  });


  // Public: Subscribe to newsletter
  router.post("/api/newsletter/subscribe", requireNewsletterEnabled, newsletterLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { email, name } = req.body || {};
    if (!email || typeof email !== "string" || !isValidEmailStrict(email)) {
      return res.status(400).json({ error: "Vul alstublieft een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const cleanName = typeof name === "string" ? name.trim().slice(0, 120) : "";

    const dupGuard = checkDuplicateSubmissionFlood("newsletter", `${getClientIp(req)}:${normalized}`, 10 * 60 * 1000, 3);
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    let isNew = false;

    // If user exists, update their preference
    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) {
          u.newsletterSubscribed = true;
        }
      });
    }

    // External subscriber record
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
    const existing = db.newsletterSubscribers.find((s: any) => s.email?.toLowerCase() === normalized);

    if (existing) {
      existing.unsubscribedAt = null;
      if (cleanName) existing.name = cleanName;
    } else {
      isNew = true;
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: cleanName,
        createdAt: new Date().toISOString(),
        unsubscribedAt: null,
        unsubscribeToken: getUnsubscribeToken(normalized),
        source: "website"
      });
    }

    saveDb(db);
    const party = getEffectivePartySettings();
    const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
    return res.json({
      success: true,
      isNew,
      message: `Hartelijk dank! U bent succesvol aangemeld voor de nieuwsbrief van ${partyLabel}.`
    });
  });

  // Public: Unsubscribe from newsletter (POST) — requires valid HMAC token, matching authenticated user, or sends confirmation link
  router.post("/api/newsletter/unsubscribe", requireNewsletterEnabled, newsletterLimiter, optionalAuth, async (req: any, res: any) => {
    const { email, token } = req.body || {};
    if (!email || typeof email !== "string" || !isValidEmailStrict(email.trim())) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const db = getDb();
    const expectedHmacToken = getUnsubscribeToken(normalized);
    // Legacy token compatibility for previously dispatched emails
    const legacySha256Token = crypto
      .createHash("sha256")
      .update(normalized + JWT_SECRET)
      .digest("hex")
      .substring(0, 24);

    const matchingSub = (db.newsletterSubscribers || []).find(
      (s: any) => s.email?.toLowerCase() === normalized
    );

    const providedToken = typeof token === "string" ? token.trim() : "";
    const hasValidToken =
      Boolean(providedToken) &&
      (timingSafeTokenMatch(providedToken, expectedHmacToken) ||
        timingSafeTokenMatch(providedToken, legacySha256Token) ||
        (matchingSub?.unsubscribeToken && timingSafeTokenMatch(providedToken, String(matchingSub.unsubscribeToken))));

    const authUserEmail = String(
      req.user?.email || (req.user?.username?.includes("@") ? req.user.username : "")
    )
      .trim()
      .toLowerCase();
    const isAuthenticatedOwner = Boolean(req.user && authUserEmail && authUserEmail === normalized);

    if (providedToken && !hasValidToken && !isAuthenticatedOwner) {
      return res.status(403).json({ error: "Ongeldige of verlopen afmeldlink. Vraag hieronder een nieuwe bevestigingslink aan." });
    }

    // If unauthenticated and no token was provided, send a signed confirmation link rather than unsubscribing an arbitrary email directly
    if (!hasValidToken && !isAuthenticatedOwner) {
      const matchingUser = (db.users || []).find((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        return uEmail === normalized;
      });
      if (matchingSub || matchingUser) {
        try {
          const origin = resolveRequestOrigin(req);
          const confirmUrl = `${origin}/nieuwsbrief/afmelden?email=${encodeURIComponent(normalized)}&token=${encodeURIComponent(expectedHmacToken)}`;
          const party = getEffectivePartySettings();
          const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
          const shortOrName = party.partyShortName || party.partyName;
          await sendTransactionalEmail(
            normalized,
            `Bevestig uw afmelding voor de ${shortOrName} nieuwsbrief`,
            `<p>U heeft aangegeven zich te willen afmelden voor de nieuwsbrief van ${partyLabel}.</p><p><a href="${confirmUrl}" style="display:inline-block;padding:10px 20px;background:${party.primaryColor};color:#fff;text-decoration:none;border-radius:6px;">Afmelding definitief bevestigen</a></p><p>Heeft u dit niet zelf aangevraagd? Dan kunt u deze e-mail negeren.</p>`,
            `Bevestig uw afmelding voor de ${shortOrName} nieuwsbrief via deze link:\n${confirmUrl}\n\nHeeft u dit niet zelf aangevraagd? Negeer deze e-mail.`
          );
        } catch (mailErr) {
          console.warn("[NEWSLETTER UNSUBSCRIBE] Kon bevestigingsmail niet versturen:", mailErr);
        }
      }
      return res.json({
        success: true,
        confirmationRequired: true,
        message: "Als dit e-mailadres bij ons is ingeschreven, ontvangt u binnen enkele minuten een e-mail met een veilige bevestigingslink om uw afmelding af te ronden."
      });
    }

    let modified = false;

    // 1. Update matching users (and sync to encrypted vault)
    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) {
          u.newsletterSubscribed = false;
          saveVaultItem("users", u);
          modified = true;
        }
      });
    }

    // 2. Update matching newsletterSubscribers
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
    let foundSub = false;
    db.newsletterSubscribers.forEach((s: any) => {
      if (s.email?.toLowerCase() === normalized) {
        s.unsubscribedAt = new Date().toISOString();
        foundSub = true;
        modified = true;
      }
    });

    if (!foundSub) {
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: "",
        createdAt: new Date().toISOString(),
        unsubscribedAt: new Date().toISOString(),
        unsubscribeToken: expectedHmacToken,
        source: "unsubscribe"
      });
      modified = true;
    }

    if (modified) saveDb(db);

    const partyDone = getEffectivePartySettings();
    const partyLabelDone = partyDone.partyShortName ? `${partyDone.partyName} (${partyDone.partyShortName})` : partyDone.partyName;
    return res.json({
      success: true,
      message: `U bent succesvol afgemeld voor de nieuwsbrief van ${partyLabelDone}.`
    });
  });

  // Public: Unsubscribe GET redirect
  router.get("/api/newsletter/unsubscribe", requireNewsletterEnabled, (req: any, res: any) => {
    const email = (req.query.email as string) || "";
    const token = (req.query.token as string) || "";
    return res.redirect(`/nieuwsbrief/afmelden?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`);
  });

  // Admin: Get newsletter subscribers
  router.get("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const activeRecipients = getActiveNewsletterRecipients(db);
    const externalSubscribers = (db.newsletterSubscribers || []).map((s: any) => ({
      id: s.id,
      email: s.email,
      name: s.name || "",
      createdAt: s.createdAt,
      unsubscribedAt: s.unsubscribedAt,
      isSubscribed: !s.unsubscribedAt,
      type: "external"
    }));

    const memberSubscribers = (db.users || []).filter((u: any) => {
      const email = (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : "");
      return Boolean(email);
    }).map((u: any) => ({
      id: u.id,
      email: (u.email && u.email.trim()) || u.username,
      name: u.fullName || u.username,
      createdAt: u.createdAt,
      isSubscribed: u.newsletterSubscribed !== false && u.isActive !== false && !u.processingRestricted,
      role: u.role || "member",
      type: "member"
    }));

    return res.json({
      totalActive: activeRecipients.length,
      activeRecipients,
      externalSubscribers,
      memberSubscribers
    });
  });

  // Admin: Add subscriber manually
  router.post("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { email, name } = req.body;
    if (!email || typeof email !== "string" || !email.includes("@")) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const db = getDb();
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];

    const existing = db.newsletterSubscribers.find((s: any) => s.email?.toLowerCase() === normalized);
    if (existing) {
      existing.unsubscribedAt = null;
      if (name) existing.name = name.trim();
    } else {
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: name ? name.trim() : "",
        createdAt: new Date().toISOString(),
        unsubscribedAt: null,
        unsubscribeToken: getUnsubscribeToken(normalized),
        source: "admin_manual"
      });
    }

    saveDb(db);
    return res.json({ success: true, message: `Abonnee ${normalized} succesvol toegevoegd.` });
  });

  // Admin: Remove / Unsubscribe subscriber
  router.delete("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const email = req.body?.email || req.query?.email;
    if (!email) return res.status(400).json({ error: "E-mailadres is verplicht." });

    const normalized = String(email).trim().toLowerCase();
    const db = getDb();

    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) u.newsletterSubscribed = false;
      });
    }

    if (Array.isArray(db.newsletterSubscribers)) {
      db.newsletterSubscribers.forEach((s: any) => {
        if (s.email?.toLowerCase() === normalized) {
          s.unsubscribedAt = new Date().toISOString();
        }
      });
    }

    saveDb(db);
    return res.json({ success: true, message: `Abonnee ${normalized} afgemeld.` });
  });

  // Admin: Newsletter Mailings History & Drafts
  router.get("/api/admin/newsletter/history", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    return res.json(db.newsletters || []);
  });

  // Admin: Save Newsletter Draft
  router.post("/api/admin/newsletter/save", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { id, subject, preheader, bannerUrl, introTitle, introText, ctaButtonText, ctaButtonUrl, ctaButtonColor, items } = req.body;
    if (!subject) return res.status(400).json({ error: "Onderwerp is verplicht." });

    const db = getDb();
    if (!db.newsletters) db.newsletters = [];

    const newsletterRecord = {
      id: id || String(Date.now()),
      subject: String(subject).trim(),
      preheader: preheader ? String(preheader).trim() : "",
      bannerUrl: bannerUrl || "",
      introTitle: introTitle ? String(introTitle).trim() : "",
      introText: introText || "",
      ctaButtonText: ctaButtonText || "",
      ctaButtonUrl: ctaButtonUrl || "",
      ctaButtonColor: ctaButtonColor || "#EAB308",
      items: Array.isArray(items) ? items : [],
      status: "draft",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const existingIdx = db.newsletters.findIndex((n: any) => n.id === newsletterRecord.id);
    if (existingIdx >= 0) {
      db.newsletters[existingIdx] = {
        ...db.newsletters[existingIdx],
        ...newsletterRecord,
        createdAt: db.newsletters[existingIdx].createdAt,
        updatedAt: new Date().toISOString()
      };
    } else {
      db.newsletters.unshift(newsletterRecord);
    }

    saveDb(db);
    return res.json({ success: true, newsletter: newsletterRecord, message: "Concept opgeslagen." });
  });

  // Admin: Delete Newsletter Draft or History
  router.delete("/api/admin/newsletter/:id", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.newsletters) db.newsletters = [];
    db.newsletters = db.newsletters.filter((n: any) => n.id !== req.params.id);
    saveDb(db);
    return res.json({ success: true, message: "Mailing verwijderd." });
  });

  // Admin: Preview Newsletter HTML
  router.post("/api/admin/newsletter/preview", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { newsletter } = req.body;
    if (!newsletter) return res.status(400).json({ error: "Nieuwsbrief data ontbreekt." });

    const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
    const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;

    const party = getEffectivePartySettings();
    const fallbackDomain =
      (party.contactEmail && party.contactEmail.includes("@")
        ? party.contactEmail.split("@")[1].trim()
        : "") || (isLocal ? "voorbeeld.nl" : String(host).split(":")[0]);
    const previewEmail = req.user.email || req.user.username || `lezer@${fallbackDomain}`;
    const token = getUnsubscribeToken(previewEmail);
    const html = generateNewsletterHtml(newsletter, previewEmail, baseUrl, token);
    const text = generateNewsletterText(newsletter, previewEmail, baseUrl, token);

    return res.json({ html, text });
  });

  // Admin: Send Newsletter (Test or Live to All)
  router.post("/api/admin/newsletter/send", requireNewsletterEnabled, requireAuth, requireAdmin, async (req: any, res: any) => {
    const { newsletter, isTest, testEmail, testRecipient } = req.body;
    if (!newsletter || !newsletter.subject) {
      return res.status(400).json({ error: "Nieuwsbrief onderwerp en inhoud zijn verplicht." });
    }

    const db = getDb();
    const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
    const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;
    const publicDir = path.join(process.cwd(), "public");

    if (isTest) {
      const candidateEmail = testEmail || testRecipient;
      const targetEmail = (candidateEmail && typeof candidateEmail === "string" && candidateEmail.includes("@"))
        ? candidateEmail.trim()
        : (req.user.email || req.user.username);

      if (!targetEmail || !targetEmail.includes("@")) {
        return res.status(400).json({ error: "Vul een geldig e-mailadres in voor de test e-mail." });
      }

      const testToken = getUnsubscribeToken(targetEmail);
      const testSubject = `[TEST] ${newsletter.subject}`;
      const dispatchPkg = prepareNewsletterForDispatch(newsletter, targetEmail, baseUrl, testToken, publicDir);
      const unsubscribeUrl = `${baseUrl.replace(/\/+$/, "")}/nieuwsbrief/afmelden?email=${encodeURIComponent(targetEmail)}&token=${encodeURIComponent(testToken)}`;

      const dispatchResult = await sendTransactionalEmail(
        targetEmail,
        testSubject,
        dispatchPkg.html,
        dispatchPkg.text,
        {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        },
        dispatchPkg.attachments
      );

      if (!dispatchResult.success) {
        return res.status(500).json({
          error: dispatchResult.simulated
            ? "SMTP-configuratie ontbreekt op deze server. Stel uw SMTP-gegevens in via Partij-instellingen > E-mail & SMTP (of via .env) en probeer opnieuw."
            : `Fout bij verzenden via SMTP-server (${getEffectiveSmtpConfig().host || 'onbekend'}): ${dispatchResult.error}`
        });
      }

      return res.json({
        success: true,
        isTest: true,
        delivered: true,
        recipient: targetEmail,
        message: `Test e-mail succesvol verzonden naar ${targetEmail}!`
      });
    }

    // Live blast to all active recipients
    const recipients = getActiveNewsletterRecipients(db);
    if (recipients.length === 0) {
      return res.status(400).json({ error: "Er zijn momenteel geen actieve abonnees geregistreerd om de nieuwsbrief naar te verzenden." });
    }

    let sentCount = 0;
    for (const recipient of recipients) {
      const token = getUnsubscribeToken(recipient.email);
      const dispatchPkg = prepareNewsletterForDispatch(newsletter, recipient.email, baseUrl, token, publicDir);
      const unsubscribeUrl = `${baseUrl.replace(/\/+$/, "")}/nieuwsbrief/afmelden?email=${encodeURIComponent(recipient.email)}&token=${encodeURIComponent(token)}`;

      try {
        const sendRes = await sendTransactionalEmail(
          recipient.email,
          newsletter.subject,
          dispatchPkg.html,
          dispatchPkg.text,
          {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
          },
          dispatchPkg.attachments
        );
        if (sendRes.success) {
          sentCount++;
        } else {
          console.error(`Fout bij verzenden naar ${recipient.email}:`, sendRes.error);
        }
      } catch (err: any) {
        console.error(`Fout bij verzenden naar ${recipient.email}:`, err.message);
      }
    }

    if (sentCount === 0) {
      return res.status(500).json({
        error: "Nieuwsbrief kon naar geen enkele abonnee verzonden worden. Controleer de SMTP-instellingen in .env en de serverlogs."
      });
    }

    // Save sent newsletter in archive
    if (!db.newsletters) db.newsletters = [];
    const newsletterRecord = {
      ...newsletter,
      id: newsletter.id || String(Date.now()),
      status: "sent",
      sentAt: new Date().toISOString(),
      recipientCount: recipients.length,
      sentCount,
      sentBy: req.user.username || "Admin"
    };

    const existingIdx = db.newsletters.findIndex((n: any) => n.id === newsletterRecord.id);
    if (existingIdx >= 0) {
      db.newsletters[existingIdx] = newsletterRecord;
    } else {
      db.newsletters.unshift(newsletterRecord);
    }
    saveDb(db);

    return res.json({
      success: true,
      recipientCount: recipients.length,
      sentCount,
      message: `Nieuwsbrief '${newsletter.subject}' is succesvol verzonden naar ${sentCount} van de ${recipients.length} abonnees!`
    });
  });

  // Admin: Check / Test SMTP Configuration
  router.get("/api/admin/system/smtp-status", requireAuth, requireAdmin, async (req: any, res: any) => {
    const smtp = getEffectiveSmtpConfig();
    const host = smtp.host || "";
    const user = smtp.user || "";
    const pass = smtp.pass || "";
    const port = String(smtp.port || 587);

    if (!host || !user || !pass) {
      return res.json({
        configured: false,
        host: host || null,
        user: user || null,
        port,
        source: smtp.source,
        hasPass: !!pass,
        message: "SMTP is nog niet volledig geconfigureerd (stel dit in via Partij-instellingen > E-mail & SMTP of .env)."
      });
    }

    const transporter = getEmailTransporter();
    if (!transporter) {
      return res.json({
        configured: false,
        message: "Kon geen e-mail transporter aanmaken."
      });
    }

    try {
      await transporter.verify();
      return res.json({
        configured: true,
        verified: true,
        host,
        user,
        port,
        source: smtp.source,
        message: `SMTP-verbinding met ${host}:${port} is succesvol geverifieerd!`
      });
    } catch (err: any) {
      return res.json({
        configured: true,
        verified: false,
        host,
        user,
        port,
        source: smtp.source,
        error: err.message,
        message: `SMTP-verbinding of authenticatie met ${host}:${port} is mislukt: ${err.message}`
      });
    }
  });

  // Push Notifications API endpoints
  router.get("/api/push/vapid-public-key", (req, res) => {
    const db = getDb();
    const { publicKey } = ensureVapidKeys(db, saveDb);
    res.json({ publicKey });
  });

  router.post("/api/push/subscribe", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const userRecord = (db.users || []).find((u: any) => u.id === req.user?.id);
    if (userRecord && (userRecord.processingRestricted || userRecord.isActive === false)) {
      return res.status(403).json({ error: "Pushmeldingen kunnen niet worden geactiveerd zolang uw verwerking is beperkt of uw account inactief is." });
    }
    const { subscription, userAgent } = req.body;
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ error: "Ongeldige push subscription gegevens" });
    }

    const saved = savePushSubscription(db, req.user, subscription, userAgent, saveDb);
    if (!saved) {
      return res.status(400).json({ error: "Kon push subscription niet opslaan" });
    }

    res.json({ success: true, message: "Push notificaties succesvol geactiveerd" });
  });

  router.post("/api/push/unsubscribe", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const { endpoint } = req.body;
    removePushSubscription(db, req.user.id, endpoint, saveDb);
    res.json({ success: true, message: "Push subscription verwijderd" });
  });

  router.get("/api/push/status", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const subs = (db.pushSubscriptions || []).filter((s: any) => s.userId === req.user.id);
    res.json({
      isSubscribed: subs.length > 0,
      subscriptionCount: subs.length
    });
  });

  router.post("/api/push/test", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const pushParty = getEffectivePartySettings();
    const pushPartyLabel = pushParty.partyShortName
      ? `${pushParty.partyName} (${pushParty.partyShortName})`
      : pushParty.partyName;
    const payload = {
      title: `🔔 Test Notificatie — ${pushPartyLabel}`,
      body: `Hallo ${req.user.fullName || req.user.username}! Uw PWA push notificaties voor belafspraken werken perfect.`,
      url: "/dashboard",
      tag: "test-notification"
    };

    try {
      const result = await sendPushNotificationToUser(db, req.user.id, payload, saveDb);
      if (result.sent === 0 && result.failed === 0) {
        return res.status(404).json({ error: "Geen actieve push subscriptions gevonden voor uw account op dit apparaat. Schakel eerst notificaties in." });
      }
      res.json({
        success: true,
        message: `Testnotificatie verzonden naar ${result.sent} apparaat/apparaten`,
        sent: result.sent,
        failed: result.failed
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij verzenden van testnotificatie" });
    }
  });


  return router;
}
