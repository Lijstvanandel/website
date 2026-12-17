/**
 * Helper to record a document view event to the audit backend
 */
export async function logDocumentView(params: {
  filename: string;
  title?: string;
  documentTitle?: string;
  dossierName?: string;
  documentId?: string | null;
  source?: string;
}) {
  const finalFilename = (params.filename || "").trim();
  if (!finalFilename) return;

  const token =
    localStorage.getItem("auth_token") ||
    sessionStorage.getItem("auth_token") ||
    localStorage.getItem("token") ||
    sessionStorage.getItem("token");

  try {
    fetch("/api/council/audit/document-view", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        filename: finalFilename,
        title: params.title || params.documentTitle || finalFilename,
        dossierName: params.dossierName || "Overig",
        documentId: params.documentId || null,
        source: params.source || "viewer",
      }),
    }).catch(() => {
      // Fire-and-forget background audit
    });
  } catch {
    // Ignore network failure
  }
}

/**
 * Helper to record a search query event to the audit backend
 */
export async function logCouncilSearch(params: {
  query: string;
  resultsCount?: number;
  tookMs?: number;
  filters?: any;
}) {
  const trimmed = (params.query || "").trim();
  if (!trimmed) return;

  const token =
    localStorage.getItem("auth_token") ||
    sessionStorage.getItem("auth_token") ||
    localStorage.getItem("token") ||
    sessionStorage.getItem("token");

  try {
    fetch("/api/council/audit/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        query: trimmed,
        totalHits: params.resultsCount ?? 0,
        tookMs: params.tookMs ?? 0,
        filters: params.filters || {},
      }),
    }).catch(() => {
      // Fire-and-forget background audit
    });
  } catch {
    // Ignore network failure
  }
}

/**
 * Helper to record a global navbar search query event (news, standpunten, agenda) to the audit backend.
 * Works seamlessly whether the visitor is logged in or an anonymous guest.
 */
export async function logNavbarSearch(params: {
  query: string;
  resultsCount: number;
  countsBreakdown?: {
    all: number;
    nieuws: number;
    standpunt: number;
    agenda: number;
  };
  activeTab?: string;
}) {
  const trimmed = (params.query || "").trim();
  if (!trimmed) return;

  const token =
    localStorage.getItem("auth_token") ||
    sessionStorage.getItem("auth_token") ||
    localStorage.getItem("token") ||
    sessionStorage.getItem("token");

  try {
    fetch("/api/navbar/audit/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        query: trimmed,
        resultsCount: params.resultsCount,
        countsBreakdown: params.countsBreakdown || null,
        activeTab: params.activeTab || "all",
        source: "navbar",
      }),
    }).catch(() => {
      // Fire-and-forget background audit
    });
  } catch {
    // Ignore network failure
  }
}

/**
 * Helper to record a Motie-Radar inspection/action event to the council audit log
 */
export async function logMotieRadarAction(params: {
  action: string;
  clusterId?: string;
  motionId?: string;
  query?: string;
  metadata?: Record<string, unknown>;
}) {
  const cleanAction = String(params.action || "").trim();
  if (!cleanAction) return;

  const token =
    localStorage.getItem("auth_token") ||
    sessionStorage.getItem("auth_token") ||
    localStorage.getItem("token") ||
    sessionStorage.getItem("token");

  try {
    fetch("/api/council/audit/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        query: params.query || `motie-radar:${cleanAction}`,
        totalHits: 1,
        tookMs: 0,
        filters: {
          source: "motie_radar",
          action: cleanAction,
          ...(params.clusterId ? { clusterId: params.clusterId } : {}),
          ...(params.motionId ? { motionId: params.motionId } : {}),
          ...(params.metadata || {}),
        },
      }),
    }).catch(() => {
      // Fire-and-forget background audit
    });
  } catch {
    // Ignore network failure
  }
}

/**
 * Helper to record an Amendment Scanner event to the council audit log
 */
export async function logAmendmentScanAction(params: {
  action: string;
  topicId?: string | null;
  scanId?: string | null;
  amendmentId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  const cleanAction = String(params.action || "").trim();
  if (!cleanAction) return;

  const token =
    localStorage.getItem("auth_token") ||
    sessionStorage.getItem("auth_token") ||
    localStorage.getItem("token") ||
    sessionStorage.getItem("token");

  try {
    fetch("/api/council/audit/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        query: `amendment-scanner:${cleanAction}`,
        totalHits: 1,
        tookMs: 0,
        filters: {
          source: "amendment_scanner",
          action: cleanAction,
          ...(params.topicId ? { topicId: params.topicId } : {}),
          ...(params.scanId ? { scanId: params.scanId } : {}),
          ...(params.amendmentId ? { amendmentId: params.amendmentId } : {}),
          ...(params.metadata || {}),
        },
      }),
    }).catch(() => {
      // Fire-and-forget background audit
    });
  } catch {
    // Ignore network failure
  }
}



