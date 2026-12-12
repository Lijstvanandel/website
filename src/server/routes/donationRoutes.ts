import express from "express";
import crypto from "crypto";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { verifyAntiSpamSubmission, getClientIp } from "../antiSpamService.js";
import { getEffectivePartySettings } from "../partySettingsService.js";

export interface DonationRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  getStripe: () => any;
  resolveRequestOrigin: (req: any) => string;
}

/**
 * AVG Artikel 9 compliance: political party donations reveal political opinions.
 * Never publish donorName or message publicly unless the donor explicitly opted in
 * via publishPublicly === true (default false; existing donations without this flag stay anonymous).
 */
export function sanitizeDonationForPublic(d: any) {
  const allowPublicIdentity = d?.publishPublicly === true;
  return {
    id: d.id,
    amount: d.amount,
    donorName:
      allowPublicIdentity && d.donorName
        ? String(d.donorName).length > 25
          ? String(d.donorName).substring(0, 25) + "..."
          : String(d.donorName)
        : "Anoniem",
    message: allowPublicIdentity && d.message ? String(d.message) : null,
    status: d.status,
    createdAt: d.completedAt || d.createdAt,
  };
}

export function createDonationRouter(deps: DonationRouterDeps): express.Router {
  const { getDb, saveDb, getStripe, resolveRequestOrigin } = deps;
  const router = express.Router();

  const donationCheckoutLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 25,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel donatieverzoeken vanaf dit IP-adres. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const donationVerifyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel verificatieverzoeken voor donaties vanaf dit IP-adres. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  // Donations Endpoints (Stripe checkout + anti-spam + AVG Art. 9 opt-in)
  router.post("/api/donations/create-checkout-session", donationCheckoutLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { amount, donorName, donorEmail, message, agreedToTerms, publishPublicly } = req.body || {};
    const numAmount = parseFloat(String(amount));

    if (!Number.isFinite(numAmount) || numAmount < 1) {
      return res.status(400).json({ error: "Donatiebedrag moet minimaal € 1,00 zijn." });
    }

    if (numAmount > 4500) {
      return res.status(400).json({
        error:
          "Giften boven € 4.500,- vereisen voorafgaande schriftelijke instemming van het bestuur conform artikel 3 van het Giftenreglement.",
      });
    }

    if (!agreedToTerms) {
      return res.status(400).json({ error: "U dient akkoord te gaan met de bepalingen uit het Giftenreglement." });
    }

    const cleanName = typeof donorName === "string" && donorName.trim() ? donorName.trim().slice(0, 120) : "Anoniem";
    const cleanEmail = typeof donorEmail === "string" ? donorEmail.trim().slice(0, 254) : "";
    const cleanMessage = typeof message === "string" ? message.trim().slice(0, 500) : "";
    const allowPublicDisplay = publishPublicly === true;

    const db = getDb();
    if (!Array.isArray(db.donations)) {
      db.donations = [];
    }

    const donationId = `don_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
    const origin = resolveRequestOrigin(req);
    const stripe = getStripe();

    if (stripe) {
      try {
        const session = await stripe.checkout.sessions.create({
          line_items: [
            {
              price_data: {
                currency: "eur",
                product_data: {
                  name: `Vrijwillige Gift aan ${getEffectivePartySettings().partyName}`,
                  description: (() => {
                    const p = getEffectivePartySettings();
                    const lbl = p.partyShortName ? `${p.partyName} (${p.partyShortName})` : p.partyName;
                    return `Steun aan politieke partij ${lbl} (Giftenreglement conform)`;
                  })(),
                },
                unit_amount: Math.round(numAmount * 100),
              },
              quantity: 1,
            },
          ],
          mode: "payment",
          customer_email: cleanEmail && cleanEmail.includes("@") ? cleanEmail : undefined,
          client_reference_id: donationId,
          metadata: {
            donationId,
            donorName: cleanName,
            donorEmail: cleanEmail,
            message: cleanMessage,
            publishPublicly: allowPublicDisplay ? "true" : "false",
            type: "party_donation",
          },
          success_url: `${origin}/doneren?donation_success=true&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/doneren?donation_cancelled=true`,
        });

        db.donations.push({
          id: donationId,
          amount: numAmount,
          donorName: cleanName,
          donorEmail: cleanEmail,
          message: cleanMessage,
          publishPublicly: allowPublicDisplay,
          status: "pending",
          stripeSessionId: session.id,
          createdAt: new Date().toISOString(),
        });
        saveDb(db);

        return res.json({ checkoutUrl: session.url, sessionId: session.id, donationId });
      } catch (err: any) {
        console.error("Fout bij aanmaken Stripe checkout sessie voor donatie:", err?.message || err);
        return res.status(500).json({ error: "Fout bij initialiseren van Stripe betaalomgeving." });
      }
    }

    // Never allow simulated payment bypass in production
    if (process.env.NODE_ENV === "production") {
      return res.status(503).json({
        error: "Online betalingen zijn tijdelijk niet beschikbaar. Neem contact op met de penningmeester.",
      });
    }

    // Development-only simulation fallback with unguessable random token
    const simSessionId = `sim_don_${crypto.randomBytes(16).toString("hex")}`;
    db.donations.push({
      id: donationId,
      amount: numAmount,
      donorName: cleanName,
      donorEmail: cleanEmail,
      message: cleanMessage,
      publishPublicly: allowPublicDisplay,
      status: "pending",
      stripeSessionId: simSessionId,
      createdAt: new Date().toISOString(),
    });
    saveDb(db);

    return res.json({
      checkoutUrl: `${origin}/doneren?donation_success=true&session_id=${simSessionId}&simulated=true`,
      sessionId: simSessionId,
      donationId,
    });
  });

  // Verify Donation Session (rate-limited, strict exact sessionId match, no production simulation bypass, no email PII leak)
  router.get("/api/donations/verify-session", donationVerifyLimiter, async (req: any, res: any) => {
    const sessionId = String(req.query.sessionId || "").trim();
    if (!sessionId || sessionId.length < 12 || sessionId.length > 200) {
      return res.status(400).json({ error: "Geen geldig sessie ID opgegeven" });
    }

    const db = getDb();
    if (!Array.isArray(db.donations)) {
      db.donations = [];
    }

    // Strictly exact match on stored stripeSessionId (never substring .includes matching)
    const donation = db.donations.find(
      (d: any) => typeof d.stripeSessionId === "string" && d.stripeSessionId === sessionId
    );
    if (!donation) {
      return res.status(404).json({ error: "Donatie bij deze sessie niet gevonden" });
    }

    if (donation.status === "completed") {
      return res.json({ success: true, donation: sanitizeDonationForPublic(donation) });
    }

    let isPaid = false;
    const stripe = getStripe();

    if (sessionId.startsWith("sim_don_")) {
      // Only permit simulated completion in non-production when Stripe is not configured
      if (process.env.NODE_ENV !== "production" && !stripe) {
        isPaid = true;
      }
    } else if (stripe) {
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        const matchesDonation =
          session.client_reference_id === donation.id ||
          session.metadata?.donationId === donation.id;
        if (session.payment_status === "paid" && matchesDonation) {
          isPaid = true;
          if (session.amount_total) {
            donation.amount = session.amount_total / 100;
          }
        }
      } catch (err: any) {
        console.error("Fout bij ophalen Stripe donatiesessie:", err?.message || err);
      }
    }

    if (isPaid) {
      donation.status = "completed";
      donation.completedAt = new Date().toISOString();
      saveDb(db);

      return res.json({
        success: true,
        message: "Donatie succesvol ontvangen!",
        donation: sanitizeDonationForPublic(donation),
      });
    }

    return res.json({
      success: false,
      status: donation.status,
      message: "Betaling is nog niet afgerond bij Stripe.",
    });
  });

  // List Donations (Publicly visible totals and AVG Art. 9 opt-in sanitized donations)
  router.get("/api/donations", (_req: any, res: any) => {
    const db = getDb();
    const donations = Array.isArray(db.donations) ? db.donations : [];
    const completed = donations.filter((d: any) => d.status === "completed");
    const totalRaised = completed.reduce((sum: number, d: any) => sum + (Number(d.amount) || 0), 0);

    const publicDonations = completed.map((d: any) => {
      const sanitized = sanitizeDonationForPublic(d);
      return {
        id: sanitized.id,
        amount: sanitized.amount,
        donorName: sanitized.donorName,
        message: sanitized.message,
        createdAt: sanitized.createdAt,
      };
    });

    res.json({
      totalRaised,
      donationCount: completed.length,
      donations: publicDonations,
    });
  });

  return router;
}
