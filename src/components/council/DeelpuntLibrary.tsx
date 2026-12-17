import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  FilePlus2,
  FileText,
  FolderOpen,
  MessageSquare,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import DeelpuntDocumentWorkspace, { type DeelpuntCategory } from "./DeelpuntDocumentWorkspace";

interface DeelpuntDocumentSummary {
  docUid: string;
  title: string;
  description: string;
  category: DeelpuntCategory;
  fileType: "docx" | "pdf";
  originalFilename: string;
  uploadedByName: string;
  uploadedById: string;
  originSiteId: string;
  originSiteName: string;
  createdAt: string;
  updatedAt: string;
  lastEditedByName: string;
  lastEditedBySite: string;
  currentVersion: number;
  revision: number;
  currentFileSize: number;
  shareWithPartners: boolean;
  commentsCount: number;
  versionsCount: number;
  excerpt: string;
}

interface PartnerStatus {
  ownSite: { siteId: string; siteName: string; baseUrl: string };
  configuredPartners: Array<{ siteId: string; siteName: string; baseUrl: string }>;
  lastSyncedAt: string | null;
  partnerResults: Array<{ siteId: string; siteName: string; ok: boolean; syncedCount: number; error?: string }>;
}

interface Props {
  token: string | null;
  user: any;
  embedded?: boolean;
}

const CATEGORY_OPTIONS: Array<{ id: "all" | DeelpuntCategory; label: string }> = [
  { id: "all", label: "Alles" },
  { id: "motie", label: "Moties" },
  { id: "amendement", label: "Amendementen" },
  { id: "onderzoek", label: "Onderzoeken" },
  { id: "document", label: "Documenten" },
];

const CATEGORY_SINGULAR: Record<DeelpuntCategory, string> = {
  motie: "Motie",
  amendement: "Amendement",
  onderzoek: "Onderzoek",
  document: "Document",
};

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("nl-NL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("nl-NL", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function DeelpuntLibrary({ token, user, embedded = false }: Props) {
  const [documents, setDocuments] = useState<DeelpuntDocumentSummary[]>([]);
  const [partnerStatus, setPartnerStatus] = useState<PartnerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingPartners, setSyncingPartners] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  const [selectedDocUid, setSelectedDocUid] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | DeelpuntCategory>("all");
  const [originFilter, setOriginFilter] = useState<string>("all");
  const [fileTypeFilter, setFileTypeFilter] = useState<"all" | "docx" | "pdf">("all");

  // Upload modal
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadCategory, setUploadCategory] = useState<DeelpuntCategory>("motie");
  const [uploadShareWithPartners, setUploadShareWithPartners] = useState(true);
  const [uploading, setUploading] = useState(false);

  // Create blank collaborative DOCX modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createCategory, setCreateCategory] = useState<DeelpuntCategory>("motie");
  const [createShareWithPartners, setCreateShareWithPartners] = useState(true);
  const [creating, setCreating] = useState(false);

  const authHeaders = useMemo(() => {
    const h: Record<string, string> = {};
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [token]);

  const isAdmin = useMemo(() => {
    const role = String(user?.role || "").toLowerCase();
    return ["admin", "superadmin", "voorzitter", "secretaris", "key-user"].includes(role);
  }, [user]);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/gedeelde-omgeving/documents", {
        headers: authHeaders,
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Kon documentbibliotheek van de Gedeelde omgeving niet laden.");
      setDocuments(Array.isArray(data.documents) ? data.documents : []);
      if (data.partnerStatus) setPartnerStatus(data.partnerStatus);
    } catch (err: any) {
      setError(err?.message || "Kon documenten niet laden.");
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void fetchDocuments();
  }, [fetchDocuments]);

  const handlePartnerSync = async () => {
    setSyncingPartners(true);
    setSyncFeedback(null);
    setError(null);
    try {
      const res = await fetch("/api/gedeelde-omgeving/partners/sync", {
        method: "POST",
        headers: authHeaders,
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Synchronisatie mislukt.");
      if (data.partnerStatus) setPartnerStatus(data.partnerStatus);
      await fetchDocuments();
      setSyncFeedback(`Partnersynchronisatie voltooid (${data.totalSynced ?? 0} documenten verwerkt).`);
    } catch (err: any) {
      setError(err?.message || "Synchronisatie met partnerfractie mislukt.");
    } finally {
      setSyncingPartners(false);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) return;
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", uploadFile);
      if (uploadTitle.trim()) fd.append("title", uploadTitle.trim());
      if (uploadDescription.trim()) fd.append("description", uploadDescription.trim());
      fd.append("category", uploadCategory);
      fd.append("shareWithPartners", String(uploadShareWithPartners));

      const res = await fetch("/api/gedeelde-omgeving/documents/upload", {
        method: "POST",
        headers: authHeaders,
        credentials: "include",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Uploaden mislukt.");
      }
      setShowUploadModal(false);
      setUploadFile(null);
      setUploadTitle("");
      setUploadDescription("");
      await fetchDocuments();
      setSelectedDocUid(data.document.docUid);
    } catch (err: any) {
      setError(err?.message || "Uploaden mislukt.");
    } finally {
      setUploading(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createTitle.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/gedeelde-omgeving/documents/create", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          title: createTitle.trim(),
          description: createDescription.trim(),
          category: createCategory,
          shareWithPartners: createShareWithPartners,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Aanmaken mislukt.");
      }
      setShowCreateModal(false);
      setCreateTitle("");
      setCreateDescription("");
      await fetchDocuments();
      setSelectedDocUid(data.document.docUid);
    } catch (err: any) {
      setError(err?.message || "Aanmaken mislukt.");
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteDocument = async (doc: DeelpuntDocumentSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    setError(null);
    try {
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}`, {
        method: "DELETE",
        headers: authHeaders,
        credentials: "include",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Verwijderen mislukt.");
      }
      setDocuments((prev) => prev.filter((d) => d.docUid !== doc.docUid));
    } catch (err: any) {
      setError(err?.message || "Kon document niet verwijderen.");
    }
  };

  const distinctOrigins = useMemo(() => {
    const map = new Map<string, string>();
    if (partnerStatus?.ownSite) {
      map.set(partnerStatus.ownSite.siteId, partnerStatus.ownSite.siteName);
    }
    for (const p of partnerStatus?.configuredPartners || []) {
      map.set(p.siteId, p.siteName);
    }
    for (const d of documents) {
      if (d.originSiteId) map.set(d.originSiteId, d.originSiteName || d.originSiteId);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [documents, partnerStatus]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((d) => {
      if (categoryFilter !== "all" && d.category !== categoryFilter) return false;
      if (originFilter !== "all" && d.originSiteId !== originFilter) return false;
      if (fileTypeFilter !== "all" && d.fileType !== fileTypeFilter) return false;
      if (q) {
        const hay = `${d.title} ${d.description} ${d.uploadedByName} ${d.originSiteName} ${d.originalFilename} ${d.excerpt}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [documents, categoryFilter, originFilter, fileTypeFilter, searchQuery]);

  if (selectedDocUid) {
    return (
      <DeelpuntDocumentWorkspace
        docUid={selectedDocUid}
        token={token}
        user={user}
        onBack={() => {
          setSelectedDocUid(null);
          void fetchDocuments();
        }}
        onDocumentChanged={() => {
          void fetchDocuments();
        }}
      />
    );
  }

  const partnerCount = partnerStatus?.configuredPartners?.length || 0;

  return (
    <div className="space-y-4">
      {/* Header & Action Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Share2 className="w-3.5 h-3.5" />
              <span>Gedeelde documentbibliotheek</span>
              <span>·</span>
              <span className="tabular-nums">{documents.length} documenten</span>
              {partnerCount > 0 ? (
                <>
                  <span>·</span>
                  <span>
                    Gekoppeld met {partnerStatus!.configuredPartners.map((p) => p.siteName).join(", ")}
                  </span>
                </>
              ) : (
                <>
                  <span>·</span>
                  <span>Lokaal actief (koppel PARTNER_SITE_URLS voor partneruitwisseling)</span>
                </>
              )}
            </div>
            {!embedded && (
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                Gedeelde omgeving
              </h2>
            )}
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              Deel moties, amendementen, onderzoeken en stukken tussen gekoppelde fracties, bekijk .docx en .pdf direct in de viewer en werk live samen met versiebeheer en commentaar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {partnerCount > 0 && (
              <button
                type="button"
                onClick={handlePartnerSync}
                disabled={syncingPartners}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingPartners ? "animate-spin" : ""}`} />
                {syncingPartners ? "Synchroniseren…" : "Partner-sync"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              Nieuw document (.docx)
            </button>
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Bestand uploaden
            </button>
          </div>
        </div>

        {(error || syncFeedback) && (
          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            {error ? (
              <span className="text-rose-600 dark:text-rose-400 font-medium">{error}</span>
            ) : (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">{syncFeedback}</span>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setSyncFeedback(null);
              }}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* SharePoint-style Filter & Search Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-3.5 sm:p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Category segmented filter */}
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5 md:pb-0">
            {CATEGORY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCategoryFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === opt.id
                    ? "bg-slate-900 dark:bg-white text-white dark:text-slate-900"
                    : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Search + Origin + Format selectors */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Zoek op titel, auteur of inhoud…"
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
              />
            </div>

            {distinctOrigins.length > 1 && (
              <select
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value)}
                aria-label="Filter op fractie"
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500"
              >
                <option value="all">Alle fracties</option>
                {distinctOrigins.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={fileTypeFilter}
              onChange={(e) => setFileTypeFilter(e.target.value as "all" | "docx" | "pdf")}
              aria-label="Filter op bestandstype"
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="all">.docx &amp; .pdf</option>
              <option value="docx">Alleen .docx</option>
              <option value="pdf">Alleen .pdf</option>
            </select>
          </div>
        </div>

        {/* SharePoint Document Table */}
        {loading ? (
          <div className="p-12 text-center text-sm text-slate-500 dark:text-slate-400">
            Bibliotheek laden…
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <FolderOpen className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {documents.length === 0 ? "Nog geen documenten in de Gedeelde omgeving" : "Geen documenten voor deze selectie"}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Upload een motie, amendement of onderzoek (.docx of .pdf) of start direct een gezamenlijk document om samen te werken.
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-900/50">
                  <th className="py-2.5 pl-5 pr-3">Document</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Geüpload door</th>
                  <th className="py-2.5 px-3">Datum</th>
                  <th className="py-2.5 px-3">Versie</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">Acties</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                {filteredDocs.map((doc) => {
                  const canDelete = isAdmin || String(doc.uploadedById) === String(user?.id);
                  return (
                    <tr
                      key={doc.docUid}
                      onClick={() => setSelectedDocUid(doc.docUid)}
                      className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 cursor-pointer transition-colors group"
                    >
                      <td className="py-3.5 pl-5 pr-3 max-w-md">
                        <div className="flex items-start gap-3">
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 text-[10px] font-bold uppercase ${
                              doc.fileType === "pdf"
                                ? "bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-900/60"
                                : "bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-900/60"
                            }`}
                          >
                            {doc.fileType}
                          </div>
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                              {doc.title}
                            </p>
                            {doc.description && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {doc.description}
                              </p>
                            )}
                            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums">
                              {doc.originalFilename}
                              {doc.commentsCount > 0 && (
                                <span className="ml-2 inline-flex items-center gap-0.5 text-slate-500 dark:text-slate-400">
                                  · <MessageSquare className="w-3 h-3 inline mx-0.5" /> {doc.commentsCount}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {CATEGORY_SINGULAR[doc.category]}
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          {doc.uploadedByName}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {doc.originSiteName}
                        </p>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap tabular-nums">
                        <p className="text-xs text-slate-700 dark:text-slate-300">{formatDate(doc.createdAt)}</p>
                        <p className="text-[11px] text-slate-400 dark:text-slate-500">
                          Bijgewerkt {formatDateTime(doc.updatedAt)}
                        </p>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap tabular-nums text-xs">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          v{doc.currentVersion}
                        </span>
                        <span className="text-slate-400 dark:text-slate-500">
                          {" "}
                          · {doc.shareWithPartners ? "Gedeeld" : "Lokaal"}
                        </span>
                      </td>

                      <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDocUid(doc.docUid);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Openen
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={(e) => handleDeleteDocument(doc, e)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              title="Document verwijderen"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Document Modal (.docx & .pdf) */}
      {showUploadModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleUploadSubmit}
            className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Document uploaden naar Gedeelde omgeving
              </h3>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Bestand (.docx of .pdf, max 25 MB)
              </label>
              <input
                type="file"
                accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setUploadFile(file);
                  if (file && !uploadTitle.trim()) {
                    setUploadTitle(file.name.replace(/\.(docx|pdf)$/i, "").replace(/[_-]+/g, " "));
                  }
                }}
                required
                className="w-full text-xs text-slate-700 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-800 dark:file:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Titel
                </label>
                <input
                  type="text"
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="Bijv. Motie betaalbare starterswoningen"
                  required
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Categorie
                </label>
                <select
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value as DeelpuntCategory)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                >
                  <option value="motie">Motie</option>
                  <option value="amendement">Amendement</option>
                  <option value="onderzoek">Onderzoek</option>
                  <option value="document">Document</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Korte toelichting (optioneel)
              </label>
              <textarea
                rows={2}
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                placeholder="Waarom is dit stuk relevant voor de andere fractie?"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={uploadShareWithPartners}
                onChange={(e) => setUploadShareWithPartners(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600"
              />
              Direct delen met gekoppelde partnerfracties (bijv. OSL ↔ Echt Hoogeveen)
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Annuleren
              </button>
              <button
                type="submit"
                disabled={uploading || !uploadFile}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 disabled:opacity-50"
              >
                {uploading ? "Uploaden…" : "Uploaden & openen"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Blank Collaborative DOCX Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Nieuw gezamenlijk document (.docx)
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Titel
                </label>
                <input
                  type="text"
                  value={createTitle}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  placeholder="Bijv. Concept-amendement begroting"
                  required
                  autoFocus
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Categorie
                </label>
                <select
                  value={createCategory}
                  onChange={(e) => setCreateCategory(e.target.value as DeelpuntCategory)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                >
                  <option value="motie">Motie</option>
                  <option value="amendement">Amendement</option>
                  <option value="onderzoek">Onderzoek</option>
                  <option value="document">Document</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Korte omschrijving (optioneel)
              </label>
              <textarea
                rows={2}
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                placeholder="Doel of achtergrond van het document…"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={createShareWithPartners}
                onChange={(e) => setCreateShareWithPartners(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600"
              />
              Direct delen met gekoppelde partnerfracties
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Annuleren
              </button>
              <button
                type="submit"
                disabled={creating || !createTitle.trim()}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 disabled:opacity-50"
              >
                {creating ? "Aanmaken…" : "Aanmaken & bewerken"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
