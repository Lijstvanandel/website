/**
 * Wachtwoorden die in de openbare broncode, documentatie of .env.example (hebben ge)staan.
 * Iedereen kan ze opzoeken. Ze mogen daarom nooit toegang geven tot een account.
 */
const PUBLICLY_KNOWN_PASSWORDS = new Set([
  "admin123",
  "password123",
  "penningmeester123",
  "secretaris123",
  "voorzitter123",
  "vervang_dit_door_een_sterk_beheerderswachtwoord",
]);

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

export function isPubliclyKnownPassword(password: unknown): boolean {
  return typeof password === "string" && PUBLICLY_KNOWN_PASSWORDS.has(password.trim());
}

/**
 * Geeft ADMIN_PASSWORD terug als dat veilig genoeg is om het eerste beheerdersaccount mee aan te maken.
 */
export function getUsableAdminPassword(): string | null {
  const configured = process.env.ADMIN_PASSWORD || "";
  if (configured.trim().length < MIN_ADMIN_PASSWORD_LENGTH || isPubliclyKnownPassword(configured)) {
    return null;
  }
  return configured;
}
