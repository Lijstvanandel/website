/**
 * Document URL Helper
 * Safely routes document URLs through the /api/document/view or /api/member-documents/file
 * endpoints to avoid direct web server / reverse proxy (Nginx) static file interception and 404 errors,
 * while blocking unsafe URL schemes such as javascript: or vbscript:.
 */

export function getSafeDocumentUrl(
  fileUrl?: string | null,
  fileName?: string | null,
  href?: string | null
): string {
  const raw = fileUrl || href || "";

  // If no explicit fileUrl/href provided, but fileName is present (e.g. default PDFs)
  if (!raw || raw.trim() === "" || raw === "#") {
    if (fileName && fileName.trim()) {
      const base = fileName.trim().split("/").pop() || fileName.trim();
      return `/api/document/view?file=${encodeURIComponent(base)}`;
    }
    return "";
  }

  const trimmed = raw.trim();
  const hasControlChars = Array.from(trimmed).some((ch) => ch.charCodeAt(0) < 32);
  if (hasControlChars) {
    return "";
  }
  const normalizedScheme = trimmed.replace(/\s+/g, "").toLowerCase();

  // Strictly reject executable / unsafe URI schemes
  if (
    normalizedScheme.startsWith("javascript:") ||
    normalizedScheme.startsWith("vbscript:") ||
    normalizedScheme.startsWith("data:")
  ) {
    return "";
  }

  // Allow safe HTTPS / HTTP / Blob URLs
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }

  // Pass authenticated member document routes and /api/document/view routes through untouched
  if (
    trimmed.startsWith("/api/member-documents/file/") ||
    trimmed.startsWith("/api/document/view")
  ) {
    return trimmed;
  }

  // Extract base filename from path (e.g. /uploads/documents/abc.pdf -> abc.pdf)
  const cleanName = trimmed.split("/").pop() || trimmed;
  return `/api/document/view?file=${encodeURIComponent(cleanName)}`;
}
