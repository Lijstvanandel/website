import crypto from "crypto";

export interface TicketIdentityFields {
  id?: string | null;
  ticketCode?: string | null;
  email?: string | null;
  userId?: string | null;
}

const STAFF_ROLES = new Set([
  "admin",
  "bestuur",
  "secretaris",
  "penningmeester",
  "voorzitter",
  "vrijwilliger",
  "key_user",
]);

/**
 * Generates a deterministic HMAC-SHA256 access/cancellation token bound to a specific ticket
 * without requiring schema migrations for existing tickets.
 */
export function createTicketAccessToken(
  ticket: TicketIdentityFields,
  secret: string
): string {
  const idPart = String(ticket?.id || "").trim();
  const codePart = String(ticket?.ticketCode || "").trim().toLowerCase();
  const emailPart = String(ticket?.email || "").trim().toLowerCase();
  return crypto
    .createHmac("sha256", secret)
    .update(`osl-ticket-v1|${idPart}|${codePart}|${emailPart}`)
    .digest("base64url")
    .slice(0, 32);
}

/**
 * Constant-time verification of a signed ticket access/cancellation token.
 */
export function verifyTicketAccessToken(
  ticket: TicketIdentityFields,
  candidateToken: unknown,
  secret: string
): boolean {
  if (typeof candidateToken !== "string") return false;
  const cleaned = candidateToken.trim();
  if (!cleaned || cleaned.length > 128) return false;

  const expected = createTicketAccessToken(ticket, secret);
  const a = Buffer.from(cleaned, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isTicketStaffRole(role?: string | null): boolean {
  return Boolean(role && STAFF_ROLES.has(String(role).trim().toLowerCase()));
}

export function maskEmailForPublicTicket(email?: string | null): string {
  const raw = String(email || "").trim();
  const atIdx = raw.indexOf("@");
  if (atIdx <= 0) return "***";
  const local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function maskPhoneForPublicTicket(phone?: string | null): string {
  const raw = String(phone || "").trim();
  if (!raw) return "";
  if (raw.length <= 4) return "****";
  return `${"*".repeat(Math.max(4, raw.length - 4))}${raw.slice(-4)}`;
}

export function evaluateTicketAuthorization(options: {
  ticket: TicketIdentityFields;
  reqUser?: any;
  token?: unknown;
  confirmEmail?: unknown;
  secret: string;
  allowEmailConfirmation?: boolean;
}): {
  authorized: boolean;
  mode: "staff" | "owner" | "token" | "email" | "none";
} {
  const {
    ticket,
    reqUser,
    token,
    confirmEmail,
    secret,
    allowEmailConfirmation = false,
  } = options;

  if (reqUser && isTicketStaffRole(reqUser.role)) {
    return { authorized: true, mode: "staff" };
  }

  if (reqUser?.id && ticket?.userId && String(reqUser.id) === String(ticket.userId)) {
    return { authorized: true, mode: "owner" };
  }

  // Logged-in user viewing/cancelling their own guest ticket by matching account email
  if (
    reqUser?.email &&
    !ticket?.userId &&
    ticket?.email &&
    String(reqUser.email).trim().toLowerCase() === String(ticket.email).trim().toLowerCase()
  ) {
    return { authorized: true, mode: "owner" };
  }

  if (verifyTicketAccessToken(ticket, token, secret)) {
    return { authorized: true, mode: "token" };
  }

  if (allowEmailConfirmation && typeof confirmEmail === "string") {
    const submitted = confirmEmail.trim().toLowerCase();
    const expected = String(ticket?.email || "").trim().toLowerCase();
    // Prevent a different logged-in member from cancelling another member's ticket via guessed email
    const isDifferentLoggedInUserForMemberTicket = Boolean(
      reqUser?.id && ticket?.userId && String(reqUser.id) !== String(ticket.userId)
    );
    if (
      !isDifferentLoggedInUserForMemberTicket &&
      submitted &&
      expected &&
      submitted.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(submitted, "utf8"), Buffer.from(expected, "utf8"))
    ) {
      return { authorized: true, mode: "email" };
    }
  }

  return { authorized: false, mode: "none" };
}
