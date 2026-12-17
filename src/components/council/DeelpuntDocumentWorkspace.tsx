import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Bold,
  Check,
  Clock,
  Download,
  Edit3,
  Eye,
  FileText,
  Heading1,
  Heading2,
  History,
  Italic,
  List,
  ListOrdered,
  MessageSquare,
  Quote,
  RotateCcw,
  Save,
  Send,
  Trash2,
  Underline,
  Upload,
  Users,
  X,
} from "lucide-react";

export type DeelpuntCategory = "motie" | "amendement" | "onderzoek" | "document";

export interface DeelpuntVersionItem {
  versionNumber: number;
  createdAt: string;
  authorName: string;
  authorId: string;
  originSiteId: string;
  originSiteName: string;
  changeSummary: string;
  fileType: "docx" | "pdf";
  filename: string;
  fileSize: number;
  contentHtml: string;
  plainText: string;
}

export interface DeelpuntCommentItem {
  id: string;
  authorName: string;
  authorId: string;
  originSiteId: string;
  originSiteName: string;
  text: string;
  sectionQuote?: string;
  versionNumber: number;
  createdAt: string;
}

export interface DeelpuntFullDocument {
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
  originSiteUrl: string;
  createdAt: string;
  updatedAt: string;
  lastEditedByName: string;
  lastEditedBySite: string;
  currentVersion: number;
  revision: number;
  contentHtml: string;
  plainText: string;
  currentFileSize: number;
  shareWithPartners: boolean;
  versions: DeelpuntVersionItem[];
  comments: DeelpuntCommentItem[];
}

interface PresenceParticipant {
  clientId: string;
  userId: string;
  name: string;
  partyName: string;
  color: string;
  mode: "viewing" | "editing";
  joinedAt: string;
}

interface Props {
  docUid: string;
  token: string | null;
  user: any;
  onBack: () => void;
  onDocumentChanged: () => void;
}

const CATEGORY_LABELS: Record<DeelpuntCategory, string> = {
  motie: "Motie",
  amendement: "Amendement",
  onderzoek: "Onderzoek",
  document: "Document",
};

function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("nl-NL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBytes(bytes?: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function getInitials(name: string): string {
  const parts = String(name || "?").trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ""}${parts[parts.length - 1][0] || ""}`.toUpperCase();
}

export default function DeelpuntDocumentWorkspace({
  docUid,
  token,
  user,
  onBack,
  onDocumentChanged,
}: Props) {
  const [doc, setDoc] = useState<DeelpuntFullDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [mode, setMode] = useState<"view" | "edit">("view");
  const [inspectorTab, setInspectorTab] = useState<"comments" | "versions">("comments");
  const [previewVersion, setPreviewVersion] = useState<number | null>(null);

  // Authenticated PDF Blob viewer state
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfViewFallbackText, setPdfViewFallbackText] = useState(false);

  // Collaborative editor & WebSocket state
  const editorRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const clientIdRef = useRef<string | null>(null);
  const isRemoteUpdateRef = useRef(false);
  const patchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const latestHtmlRef = useRef<string>("");

  const [wsConnected, setWsConnected] = useState(false);
  const [participants, setParticipants] = useState<PresenceParticipant[]>([]);
  const [liveSaveState, setLiveSaveState] = useState<"idle" | "syncing" | "synced">("idle");
  const [hasUnsavedVersionChanges, setHasUnsavedVersionChanges] = useState(false);

  // Commit version modal
  const [showCommitModal, setShowCommitModal] = useState(false);
  const [changeSummary, setChangeSummary] = useState("");
  const [committing, setCommitting] = useState(false);

  // Upload new version modal
  const [showUploadVersionModal, setShowUploadVersionModal] = useState(false);
  const [newVersionFile, setNewVersionFile] = useState<File | null>(null);
  const [newVersionSummary, setNewVersionSummary] = useState("");
  const [uploadingVersion, setUploadingVersion] = useState(false);

  // Comments
  const [commentText, setCommentText] = useState("");
  const [commentQuote, setCommentQuote] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);

  const authHeaders = useMemo(() => {
    const h: Record<string, string> = {};
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [token]);

  const isAdmin = useMemo(() => {
    const role = String(user?.role || "").toLowerCase();
    return ["admin", "superadmin", "voorzitter", "secretaris", "key-user"].includes(role);
  }, [user]);

  const loadDocument = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(docUid)}`, {
        headers: authHeaders,
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Document kon niet worden geladen.");
      }
      setDoc(data.document);
      latestHtmlRef.current = data.document.contentHtml || "";
    } catch (err: any) {
      setError(err?.message || "Kon document niet ophalen.");
    } finally {
      setLoading(false);
    }
  }, [docUid, authHeaders]);

  useEffect(() => {
    void loadDocument();
  }, [loadDocument]);

  // Load authenticated PDF binary as Blob URL when viewing a PDF
  const activeVersionObj = useMemo(() => {
    if (!doc) return null;
    if (previewVersion !== null) {
      return (doc.versions || []).find((v) => v.versionNumber === previewVersion) || null;
    }
    return null;
  }, [doc, previewVersion]);

  const effectiveFileType = activeVersionObj ? activeVersionObj.fileType : doc?.fileType;
  const effectiveVersionNumber = activeVersionObj ? activeVersionObj.versionNumber : doc?.currentVersion;

  useEffect(() => {
    if (!doc || mode !== "view" || effectiveFileType !== "pdf") {
      setPdfBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setPdfLoading(true);
    setPdfViewFallbackText(false);

    const vQuery = previewVersion !== null ? `?version=${previewVersion}` : "";
    fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/file${vQuery}`, {
      headers: authHeaders,
      credentials: "include",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("PDF kon niet worden opgehaald.");
        const blob = await res.blob();
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setPdfBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return createdUrl;
        });
      })
      .catch(() => {
        if (!cancelled) setPdfViewFallbackText(true);
      })
      .finally(() => {
        if (!cancelled) setPdfLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [doc?.docUid, doc?.currentVersion, mode, effectiveFileType, previewVersion, authHeaders]);

  // Synchronize contentEditable DOM when entering edit mode
  useEffect(() => {
    if (mode === "edit" && editorRef.current && doc) {
      isRemoteUpdateRef.current = true;
      editorRef.current.innerHTML = DOMPurify.sanitize(latestHtmlRef.current || doc.contentHtml || "<p></p>");
      requestAnimationFrame(() => {
        isRemoteUpdateRef.current = false;
      });
    }
  }, [mode, doc?.docUid]);

  // Real-time WebSocket connection for collaborative editing, presence, comments & versions
  useEffect(() => {
    if (!docUid) return;
    let closedByUnmount = false;

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/gedeelde-omgeving`);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        // Cookie is sent automatically; also send token as first message if available
        if (token) {
          ws.send(JSON.stringify({ type: "auth", token }));
        }
        ws.send(
          JSON.stringify({
            type: "room:join",
            docUid,
            mode: mode === "edit" ? "editing" : "viewing",
          })
        );
      };

      ws.onmessage = (evt) => {
        let msg: any;
        try {
          msg = JSON.parse(String(evt.data || "{}"));
        } catch {
          return;
        }

        if (msg.type === "auth:ok") {
          clientIdRef.current = msg.clientId;
          setWsConnected(true);
          ws.send(
            JSON.stringify({
              type: "room:join",
              docUid,
              mode: mode === "edit" ? "editing" : "viewing",
            })
          );
          return;
        }

        if (msg.type === "doc:state") {
          setWsConnected(true);
          if (msg.clientId) clientIdRef.current = msg.clientId;
          if (Array.isArray(msg.participants)) setParticipants(msg.participants);
          if (typeof msg.contentHtml === "string") {
            latestHtmlRef.current = msg.contentHtml;
            setDoc((prev) =>
              prev
                ? {
                    ...prev,
                    contentHtml: msg.contentHtml,
                    revision: msg.revision ?? prev.revision,
                    currentVersion: msg.currentVersion ?? prev.currentVersion,
                    updatedAt: msg.updatedAt ?? prev.updatedAt,
                    lastEditedByName: msg.lastEditedByName ?? prev.lastEditedByName,
                    lastEditedBySite: msg.lastEditedBySite ?? prev.lastEditedBySite,
                  }
                : prev
            );
          }
          return;
        }

        if (msg.type === "presence:update" && Array.isArray(msg.participants)) {
          setParticipants(msg.participants);
          return;
        }

        if (msg.type === "doc:ack") {
          setLiveSaveState("synced");
          setDoc((prev) =>
            prev
              ? {
                  ...prev,
                  revision: msg.revision ?? prev.revision,
                  updatedAt: msg.updatedAt ?? prev.updatedAt,
                }
              : prev
          );
          return;
        }

        if (msg.type === "doc:patch" && msg.docUid === docUid) {
          if (msg.senderClientId && msg.senderClientId === clientIdRef.current) return;
          const sanitized = DOMPurify.sanitize(String(msg.contentHtml || ""));
          latestHtmlRef.current = sanitized;
          setDoc((prev) =>
            prev
              ? {
                  ...prev,
                  contentHtml: sanitized,
                  revision: msg.revision ?? prev.revision,
                  currentVersion: msg.currentVersion ?? prev.currentVersion,
                  updatedAt: msg.updatedAt ?? prev.updatedAt,
                  lastEditedByName: msg.editorName ?? prev.lastEditedByName,
                  lastEditedBySite: msg.editorSite ?? prev.lastEditedBySite,
                }
              : prev
          );
          if (editorRef.current && editorRef.current.innerHTML !== sanitized) {
            isRemoteUpdateRef.current = true;
            editorRef.current.innerHTML = sanitized;
            requestAnimationFrame(() => {
              isRemoteUpdateRef.current = false;
            });
          }
          return;
        }

        if (msg.type === "doc:version" && msg.docUid === docUid && msg.doc) {
          latestHtmlRef.current = msg.doc.contentHtml || "";
          setDoc(msg.doc);
          setHasUnsavedVersionChanges(false);
          if (editorRef.current) {
            isRemoteUpdateRef.current = true;
            editorRef.current.innerHTML = DOMPurify.sanitize(msg.doc.contentHtml || "");
            requestAnimationFrame(() => {
              isRemoteUpdateRef.current = false;
            });
          }
          onDocumentChanged();
          return;
        }

        if (msg.type === "doc:comment" && msg.docUid === docUid && msg.comment) {
          setDoc((prev) => {
            if (!prev) return prev;
            if ((prev.comments || []).some((c) => c.id === msg.comment.id)) return prev;
            return { ...prev, comments: [...(prev.comments || []), msg.comment] };
          });
          return;
        }

        if (msg.type === "doc:comment_deleted" && msg.docUid === docUid && msg.commentId) {
          setDoc((prev) => {
            if (!prev) return prev;
            return { ...prev, comments: (prev.comments || []).filter((c) => c.id !== msg.commentId) };
          });
          return;
        }

        if (msg.type === "doc:deleted" && msg.docUid === docUid) {
          setNotice("Dit document is verwijderd.");
          onDocumentChanged();
          setTimeout(() => onBack(), 1200);
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByUnmount) {
          const delay = Math.min(15000, 1000 * Math.pow(2, reconnectAttemptRef.current));
          reconnectAttemptRef.current += 1;
          reconnectTimerRef.current = setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect cleanly
      };
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (patchDebounceRef.current) clearTimeout(patchDebounceRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [docUid, token]);

  // Notify room when switching between Viewing and Editing
  useEffect(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: "presence:mode",
          mode: mode === "edit" ? "editing" : "viewing",
        })
      );
    }
  }, [mode]);

  const emitEditorPatch = useCallback((html: string) => {
    latestHtmlRef.current = html;
    setHasUnsavedVersionChanges(true);
    setLiveSaveState("syncing");
    setDoc((prev) => (prev ? { ...prev, contentHtml: html } : prev));

    if (patchDebounceRef.current) clearTimeout(patchDebounceRef.current);
    patchDebounceRef.current = setTimeout(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: "doc:patch",
            contentHtml: html,
          })
        );
      }
    }, 250);
  }, []);

  const handleEditorInput = () => {
    if (isRemoteUpdateRef.current || !editorRef.current) return;
    emitEditorPatch(editorRef.current.innerHTML);
  };

  const applyFormat = (command: string, value?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(command, false, value);
    emitEditorPatch(editorRef.current.innerHTML);
  };

  const handleCommitVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doc) return;
    setCommitting(true);
    setError(null);
    try {
      const htmlToSave = editorRef.current ? editorRef.current.innerHTML : latestHtmlRef.current || doc.contentHtml;
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/versions`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          contentHtml: htmlToSave,
          changeSummary: changeSummary.trim() || `Versie v${doc.currentVersion + 1} opgeslagen`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Opslaan van versie mislukt.");
      }
      setDoc(data.document);
      latestHtmlRef.current = data.document.contentHtml;
      setHasUnsavedVersionChanges(false);
      setShowCommitModal(false);
      setChangeSummary("");
      setPreviewVersion(null);
      setNotice(`Versie v${data.document.currentVersion} opgeslagen en gesynchroniseerd.`);
      onDocumentChanged();
    } catch (err: any) {
      setError(err?.message || "Opslaan mislukt.");
    } finally {
      setCommitting(false);
    }
  };

  const handleUploadNewVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doc || !newVersionFile) return;
    setUploadingVersion(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", newVersionFile);
      if (newVersionSummary.trim()) fd.append("changeSummary", newVersionSummary.trim());
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/versions/upload`, {
        method: "POST",
        headers: authHeaders,
        credentials: "include",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Uploaden van nieuwe versie mislukt.");
      }
      setDoc(data.document);
      latestHtmlRef.current = data.document.contentHtml;
      setHasUnsavedVersionChanges(false);
      setShowUploadVersionModal(false);
      setNewVersionFile(null);
      setNewVersionSummary("");
      setPreviewVersion(null);
      setNotice(`Nieuwe bestandsversie v${data.document.currentVersion} geüpload.`);
      onDocumentChanged();
    } catch (err: any) {
      setError(err?.message || "Uploaden mislukt.");
    } finally {
      setUploadingVersion(false);
    }
  };

  const handleRestoreVersion = async (versionNumber: number) => {
    if (!doc) return;
    setRestoringVersion(versionNumber);
    setError(null);
    try {
      const res = await fetch(
        `/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/versions/${versionNumber}/restore`,
        {
          method: "POST",
          headers: authHeaders,
          credentials: "include",
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "Herstellen van versie mislukt.");
      }
      setDoc(data.document);
      latestHtmlRef.current = data.document.contentHtml;
      setPreviewVersion(null);
      setHasUnsavedVersionChanges(false);
      setNotice(`Versie v${versionNumber} hersteld als nieuwe versie v${data.document.currentVersion}.`);
      onDocumentChanged();
    } catch (err: any) {
      setError(err?.message || "Herstellen mislukt.");
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleDownload = async (format?: "docx" | "pdf", versionNumber?: number) => {
    if (!doc) return;
    const params = new URLSearchParams();
    params.set("download", "1");
    if (format) params.set("format", format);
    if (versionNumber !== undefined) params.set("version", String(versionNumber));
    try {
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/file?${params.toString()}`, {
        headers: authHeaders,
        credentials: "include",
      });
      if (!res.ok) throw new Error("Download mislukt.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const ext = format || doc.fileType;
      const a = document.createElement("a");
      a.href = url;
      a.download = `${doc.title.replace(/[^a-zA-Z0-9._ -]/g, "_")}_v${versionNumber ?? doc.currentVersion}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || "Kon bestand niet downloaden.");
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doc || !commentText.trim()) return;
    setSubmittingComment(true);
    setError(null);
    try {
      const res = await fetch(`/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/comments`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          text: commentText.trim(),
          sectionQuote: commentQuote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Reactie plaatsen mislukt.");
      if (data.comment) {
        setDoc((prev) => {
          if (!prev) return prev;
          if ((prev.comments || []).some((c) => c.id === data.comment.id)) return prev;
          return { ...prev, comments: [...(prev.comments || []), data.comment] };
        });
      }
      setCommentText("");
      setCommentQuote("");
      onDocumentChanged();
    } catch (err: any) {
      setError(err?.message || "Reactie plaatsen mislukt.");
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!doc) return;
    try {
      const res = await fetch(
        `/api/gedeelde-omgeving/documents/${encodeURIComponent(doc.docUid)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: "DELETE",
          headers: authHeaders,
          credentials: "include",
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Kon reactie niet verwijderen.");
      }
      setDoc((prev) =>
        prev ? { ...prev, comments: (prev.comments || []).filter((c) => c.id !== commentId) } : prev
      );
      onDocumentChanged();
    } catch (err: any) {
      setError(err?.message || "Verwijderen mislukt.");
    }
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
        Document laden…
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 space-y-4">
        <p className="text-sm text-rose-600 dark:text-rose-400">{error || "Document niet gevonden."}</p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          Terug naar bibliotheek
        </button>
      </div>
    );
  }

  const displayedHtml = DOMPurify.sanitize(
    activeVersionObj ? activeVersionObj.contentHtml : doc.contentHtml || "<p></p>"
  );

  return (
    <div className="space-y-4">
      {/* Top workspace command bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Gedeelde omgeving · Documenten
              </button>
              <span className="text-slate-300 dark:text-slate-700">/</span>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {CATEGORY_LABELS[doc.category]}
              </span>
            </div>

            <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
              {doc.title}
            </h2>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="font-medium text-slate-700 dark:text-slate-200">{doc.originSiteName}</span>
              <span>·</span>
              <span>Geüpload door {doc.uploadedByName}</span>
              <span>·</span>
              <span>{formatDateTime(doc.createdAt)}</span>
              <span>·</span>
              <span className="uppercase font-semibold text-slate-700 dark:text-slate-300">.{doc.fileType}</span>
              <span>·</span>
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                v{effectiveVersionNumber}
              </span>
              <span>·</span>
              <span>{formatBytes(activeVersionObj ? activeVersionObj.fileSize : doc.currentFileSize)}</span>
            </div>
          </div>

          {/* Right actions + live presence */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Live collaborators */}
            {participants.length > 0 && (
              <div
                className="flex items-center gap-2 pr-2 border-r border-slate-200 dark:border-slate-800"
                title={participants.map((p) => `${p.name} (${p.partyName}) — ${p.mode === "editing" ? "bewerkt" : "bekijkt"}`).join("\n")}
              >
                <div className="flex -space-x-1.5">
                  {participants.slice(0, 5).map((p) => (
                    <span
                      key={p.clientId}
                      style={{ backgroundColor: p.color }}
                      className="w-7 h-7 rounded-full text-[11px] font-bold text-white inline-flex items-center justify-center ring-2 ring-white dark:ring-slate-900"
                      title={`${p.name} (${p.partyName})`}
                    >
                      {getInitials(p.name)}
                    </span>
                  ))}
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                  <Users className="w-3.5 h-3.5 inline mr-1 -mt-0.5" />
                  {participants.length} actief
                </span>
              </div>
            )}

            {/* Mode segmented toggle */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/70">
              <button
                type="button"
                onClick={() => setMode("view")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  mode === "view"
                    ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Bekijken
              </button>
              <button
                type="button"
                onClick={() => {
                  setPreviewVersion(null);
                  setMode("edit");
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  mode === "edit"
                    ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                Samen bewerken
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowUploadVersionModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Nieuwe versie uploaden
            </button>

            <button
              type="button"
              onClick={() => handleDownload("docx", previewVersion ?? undefined)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              .docx
            </button>

            <button
              type="button"
              onClick={() => handleDownload("pdf", previewVersion ?? undefined)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              .pdf
            </button>
          </div>
        </div>

        {(error || notice) && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 text-xs">
            {error ? (
              <span className="text-rose-600 dark:text-rose-400 font-medium">{error}</span>
            ) : (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium inline-flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                {notice}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              aria-label="Melding sluiten"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Main split workspace: Left = Viewer / Co-Editor, Right = Comments & Versions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Document Surface */}
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {previewVersion !== null && mode === "view" && (
            <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200/70 dark:border-amber-900/50 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
              <span>
                U bekijkt historische versie <strong className="tabular-nums">v{previewVersion}</strong> (actuele versie is v{doc.currentVersion}).
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleRestoreVersion(previewVersion)}
                  disabled={restoringVersion === previewVersion}
                  className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Herstel deze versie
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewVersion(null)}
                  className="font-semibold text-amber-800 dark:text-amber-300 hover:underline whitespace-nowrap shrink-0"
                >
                  Terug naar v{doc.currentVersion}
                </button>
              </div>
            </div>
          )}

          {mode === "view" ? (
            effectiveFileType === "pdf" && !pdfViewFallbackText ? (
              <div className="flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-900/60">
                  <span className="truncate font-medium text-slate-700 dark:text-slate-300">
                    Originele PDF-weergave ({activeVersionObj?.filename || doc.originalFilename})
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPdfViewFallbackText(true)}
                      className="text-slate-600 dark:text-slate-300 hover:underline whitespace-nowrap"
                    >
                      Tekstweergave tonen
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownload(undefined, previewVersion ?? undefined)}
                      className="text-blue-600 dark:text-blue-400 font-semibold hover:underline whitespace-nowrap"
                    >
                      Origineel downloaden
                    </button>
                  </div>
                </div>
                {pdfLoading || !pdfBlobUrl ? (
                  <div className="h-[680px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
                    PDF-viewer laden…
                  </div>
                ) : (
                  <iframe
                    src={pdfBlobUrl}
                    title={`PDF viewer - ${doc.title}`}
                    className="w-full h-[680px] border-0 bg-slate-100 dark:bg-slate-950"
                  />
                )}
              </div>
            ) : (
              <div>
                {effectiveFileType === "pdf" && pdfViewFallbackText && (
                  <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs bg-slate-50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-300">
                    <span>Geëxtraheerde werktekst van het PDF-document</span>
                    <button
                      type="button"
                      onClick={() => setPdfViewFallbackText(false)}
                      className="font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      Terug naar PDF-viewer
                    </button>
                  </div>
                )}
                <div className="p-6 sm:p-10 bg-slate-50/70 dark:bg-slate-950/40 min-h-[620px]">
                  <article
                    className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-lg p-6 sm:p-10 text-slate-800 dark:text-slate-100 leading-relaxed prose prose-slate dark:prose-invert prose-sm sm:prose-base max-w-none"
                    dangerouslySetInnerHTML={{ __html: displayedHtml }}
                  />
                </div>
              </div>
            )
          ) : (
            /* Real-time Collaborative Editor Surface */
            <div className="flex flex-col">
              {/* Formatting & Version Commit Bar */}
              <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => applyFormat("formatBlock", "H1")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Kop 1"
                  >
                    <Heading1 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => applyFormat("formatBlock", "H2")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Kop 2"
                  >
                    <Heading2 className="w-4 h-4" />
                  </button>
                  <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
                  <button
                    type="button"
                    onClick={() => applyFormat("bold")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Vet"
                  >
                    <Bold className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => applyFormat("italic")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Cursief"
                  >
                    <Italic className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => applyFormat("underline")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Onderstreept"
                  >
                    <Underline className="w-4 h-4" />
                  </button>
                  <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
                  <button
                    type="button"
                    onClick={() => applyFormat("insertUnorderedList")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Opsommingslijst"
                  >
                    <List className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => applyFormat("insertOrderedList")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Genummerde lijst"
                  >
                    <ListOrdered className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => applyFormat("formatBlock", "BLOCKQUOTE")}
                    className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    title="Citaat"
                  >
                    <Quote className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                    {!wsConnected
                      ? "Verbinden…"
                      : liveSaveState === "syncing"
                        ? "Live synchroniseren…"
                        : `Live gesynchroniseerd · rev ${doc.revision}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCommitModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Versie v{doc.currentVersion + 1} vastleggen
                  </button>
                </div>
              </div>

              {doc.fileType === "pdf" && (
                <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-600 dark:text-slate-300">
                  U bewerkt samen de werktekst van dit PDF-document. Bij het vastleggen van een nieuwe versie wordt automatisch een nieuwe PDF (en optioneel .docx-export) gegenereerd.
                </div>
              )}

              <div className="p-6 sm:p-10 bg-slate-50/70 dark:bg-slate-950/40 min-h-[620px]">
                <div
                  ref={editorRef}
                  contentEditable
                  suppressContentEditableWarning
                  onInput={handleEditorInput}
                  aria-label="Document gezamenlijk bewerken"
                  className="max-w-3xl mx-auto min-h-[540px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus:border-blue-500 focus:outline-none rounded-lg p-6 sm:p-10 text-slate-900 dark:text-slate-100 leading-relaxed prose prose-slate dark:prose-invert prose-sm sm:prose-base max-w-none"
                />
              </div>

              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Laatst bewerkt door <strong className="text-slate-700 dark:text-slate-200">{doc.lastEditedByName}</strong> ({doc.lastEditedBySite}) · {formatDateTime(doc.updatedAt)}
                </span>
                {hasUnsavedVersionChanges && (
                  <span className="text-amber-700 dark:text-amber-400 font-medium">
                    Live gewijzigd — leg een nieuwe versie vast om dit moment in het versiebeheer te bewaren.
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Inspector: Comments & Version History */}
        <aside className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          {/* Segmented inspector tabs */}
          <div className="grid grid-cols-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => setInspectorTab("comments")}
              className={`inline-flex items-center justify-center gap-1.5 py-3 px-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                inspectorTab === "comments"
                  ? "border-slate-900 dark:border-white text-slate-900 dark:text-white bg-white dark:bg-slate-900"
                  : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Reacties
              <span className="tabular-nums text-slate-400">({(doc.comments || []).length})</span>
            </button>
            <button
              type="button"
              onClick={() => setInspectorTab("versions")}
              className={`inline-flex items-center justify-center gap-1.5 py-3 px-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                inspectorTab === "versions"
                  ? "border-slate-900 dark:border-white text-slate-900 dark:text-white bg-white dark:bg-slate-900"
                  : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Versiebeheer
              <span className="tabular-nums text-slate-400">({(doc.versions || []).length})</span>
            </button>
          </div>

          {inspectorTab === "comments" ? (
            <div className="flex flex-col">
              {/* Comment stream */}
              <div className="p-4 space-y-3 max-h-[460px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                {(doc.comments || []).length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                    Nog geen commentaar op dit document. Plaats hieronder de eerste opmerking voor collega&apos;s uit beide fracties.
                  </p>
                ) : (
                  (doc.comments || []).map((c) => {
                    const canDelete = isAdmin || String(c.authorId) === String(user?.id);
                    return (
                      <div key={c.id} className="pt-3 first:pt-0 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {c.authorName}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c.originSiteName} · v{c.versionNumber} · {formatDateTime(c.createdAt)}
                            </p>
                          </div>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => handleDeleteComment(c.id)}
                              className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 p-1 shrink-0"
                              title="Reactie verwijderen"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        {c.sectionQuote && (
                          <p className="text-[11px] italic text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5 rounded border border-slate-200/70 dark:border-slate-700/60">
                            &ldquo;{c.sectionQuote}&rdquo;
                          </p>
                        )}
                        <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                          {c.text}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>

              {/* New comment form */}
              <form
                onSubmit={handleAddComment}
                className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 space-y-2.5"
              >
                <input
                  type="text"
                  value={commentQuote}
                  onChange={(e) => setCommentQuote(e.target.value)}
                  placeholder="Optioneel: verwijs naar passage / artikel…"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                />
                <textarea
                  rows={3}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Geef inhoudelijk commentaar op dit bestand…"
                  required
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 resize-none"
                />
                <button
                  type="submit"
                  disabled={submittingComment || !commentText.trim()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  {submittingComment ? "Plaatsen…" : "Commentaar plaatsen"}
                </button>
              </form>
            </div>
          ) : (
            /* Version History list */
            <div className="p-4 space-y-3 max-h-[640px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
              {(doc.versions || []).map((v) => {
                const isCurrent = v.versionNumber === doc.currentVersion;
                const isPreviewing = previewVersion === v.versionNumber;
                return (
                  <div key={v.versionNumber} className="pt-3 first:pt-0 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                            v{v.versionNumber}
                          </span>
                          {isCurrent && (
                            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                              Actueel
                            </span>
                          )}
                          <span className="text-[11px] uppercase text-slate-400">.{v.fileType}</span>
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-200 mt-0.5">
                          {v.changeSummary}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                          {v.authorName} ({v.originSiteName}) · {formatDateTime(v.createdAt)} · {formatBytes(v.fileSize)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setMode("view");
                          setPreviewVersion(isCurrent ? null : v.versionNumber);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold border whitespace-nowrap shrink-0 ${
                          isPreviewing
                            ? "border-blue-500 text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40"
                            : "border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        }`}
                      >
                        <FileText className="w-3 h-3" />
                        Bekijken
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownload(undefined, v.versionNumber)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3 h-3" />
                        Download
                      </button>

                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() => handleRestoreVersion(v.versionNumber)}
                          disabled={restoringVersion === v.versionNumber}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <RotateCcw className="w-3 h-3" />
                          {restoringVersion === v.versionNumber ? "Herstellen…" : "Herstel"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* Commit New Version Modal */}
      {showCommitModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCommitVersion}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-slate-500" />
                Nieuwe versie v{doc.currentVersion + 1} vastleggen
              </h3>
              <button
                type="button"
                onClick={() => setShowCommitModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              De huidige gezamenlijke tekst wordt opgeslagen als versie v{doc.currentVersion + 1} en direct gesynchroniseerd met gekoppelde partnerfracties.
            </p>
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Toelichting op deze wijziging
              </label>
              <input
                type="text"
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder="Bijv. Dictum aangescherpt n.a.v. overleg met Hoogeveen"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCommitModal(false)}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Annuleren
              </button>
              <button
                type="submit"
                disabled={committing}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 disabled:opacity-50"
              >
                {committing ? "Opslaan…" : `Vastleggen als v${doc.currentVersion + 1}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Upload New Revision (.docx / .pdf) Modal */}
      {showUploadVersionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleUploadNewVersion}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Nieuwe bestandsversie uploaden
              </h3>
              <button
                type="button"
                onClick={() => setShowUploadVersionModal(false)}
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
                onChange={(e) => setNewVersionFile(e.target.files?.[0] || null)}
                required
                className="w-full text-xs text-slate-700 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-800 dark:file:text-slate-100"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Wat is er gewijzigd?
              </label>
              <input
                type="text"
                value={newVersionSummary}
                onChange={(e) => setNewVersionSummary(e.target.value)}
                placeholder="Bijv. Definitieve opmaak met onderbouwing toegevoegd"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowUploadVersionModal(false)}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Annuleren
              </button>
              <button
                type="submit"
                disabled={uploadingVersion || !newVersionFile}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-100 disabled:opacity-50"
              >
                {uploadingVersion ? "Uploaden…" : `Uploaden als v${doc.currentVersion + 1}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
