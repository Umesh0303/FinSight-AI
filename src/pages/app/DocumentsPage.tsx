import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileText,
  Shield,
  Search,
  BookOpen,
  AlertCircle,
  Upload,
  RefreshCw,
  X,
  CheckCircle2,
  Clock,
  Layers,
  FileCheck,
  Lock,
  AlertTriangle,
  Info,
  Database,
  Ban,
  ShieldOff,
  ClipboardCheck,
  ChevronDown,
  ChevronUp,
  Trash2
} from 'lucide-react';
import { AppLayout } from '../../components/layout/AppLayout';
import { Button } from '../../components/ui/Button';
import { EmptyState, LoadingState, ErrorState } from '../../components/ui/EmptyState';
import { useApp } from '../../context/AppContext';
import {
  DocumentRagError,
  VALID_RAG_ROLES,
  approveRagDocumentSections,
  deleteRagDocument,
  getRagDocumentDetails,
  indexRagDocument,
  ingestRagDocument,
  listRagDocuments,
  rejectRagDocument,
  revokeRagDocument
} from '../../services/ragApi';
import type {
  RagAllowedRole,
  RagApprovalStatus,
  RagApproveSectionsPayload,
  RagDocumentSection,
  RagGovernanceDocument,
  RagIndexingStatus,
  RagIngestResult,
  RagSectionReviewStatus
} from '../../types/rag';

const SUPPORTED_EXTENSIONS = ['pdf', 'docx', 'txt'];
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const ROLE_LABELS: Record<RagAllowedRole, string> = {
  admin: 'Admin',
  business_analyst: 'Business Analyst',
  risk_analyst: 'Risk Analyst',
  customer: 'Customer'
};

function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(isoString?: string | null): string {
  if (!isoString) return 'N/A';
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  } catch {
    return isoString;
  }
}

function renderApprovalBadge(status: RagApprovalStatus) {
  switch (status) {
    case 'approved':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0d5941] bg-[#ecfdf5] px-2 py-0.5 rounded-md border border-[#a7f3d0]">
          <CheckCircle2 className="w-3 h-3 text-[#0d5941]" />
          Approved
        </span>
      );
    case 'rejected':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-md border border-red-200">
          <Ban className="w-3 h-3 text-red-600" />
          Rejected
        </span>
      );
    case 'revoked':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200">
          <ShieldOff className="w-3 h-3 text-rose-600" />
          Revoked
        </span>
      );
    case 'superseded':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
          <Layers className="w-3 h-3 text-slate-500" />
          Superseded
        </span>
      );
    case 'pending':
    default:
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
          <Clock className="w-3 h-3 text-amber-600" />
          Pending Approval
        </span>
      );
  }
}

function renderIndexingBadge(status: RagIndexingStatus) {
  switch (status) {
    case 'indexed':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
          <Database className="w-3 h-3 text-emerald-700" />
          Indexed
        </span>
      );
    case 'indexing':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
          <RefreshCw className="w-3 h-3 text-blue-600 animate-spin" />
          Indexing
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-md border border-red-200">
          <AlertCircle className="w-3 h-3 text-red-600" />
          Index Failed
        </span>
      );
    case 'stale':
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-800 bg-orange-50 px-2 py-0.5 rounded-md border border-orange-200">
          <AlertTriangle className="w-3 h-3 text-orange-600" />
          Stale Index
        </span>
      );
    case 'not_indexed':
    default:
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
          <Clock className="w-3 h-3 text-slate-500" />
          Not Indexed
        </span>
      );
  }
}

export const DocumentsPage: React.FC = () => {
  const { currentUser, currentRole, navigate } = useApp();
  const isAdmin = currentRole === 'ADMIN' || currentUser?.role === 'ADMIN';

  const [documents, setDocuments] = useState<RagGovernanceDocument[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [approvalFilter, setApprovalFilter] = useState<string>('All');
  const [indexingFilter, setIndexingFilter] = useState<string>('All');
  const [sortBy, setSortBy] = useState<'updated' | 'filename' | 'version' | 'sections'>('updated');

  // Modals state
  const [isUploadModalOpen, setIsUploadModalOpen] = useState<boolean>(false);
  const [reviewDocId, setReviewDocId] = useState<string | null>(null);
  const [decisionModalState, setDecisionModalState] = useState<{
    action: 'reject' | 'revoke';
    document: RagGovernanceDocument;
  } | null>(null);
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<RagGovernanceDocument | null>(null);

  // Indexing state tracking
  const [indexingDocId, setIndexingDocId] = useState<string | null>(null);

  // Action Notification Banner
  const [notification, setNotification] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const loadDocuments = useCallback(async () => {
    if (!isAdmin) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setFetchError(null);
    try {
      const { documents: list } = await listRagDocuments();
      setDocuments(list);
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Failed to load documents from the RAG API.';
      setFetchError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments, currentUser?.id]);

  // Filtered & Sorted documents
  const filteredDocuments = useMemo(() => {
    let list = [...documents];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (d) =>
          d.filename.toLowerCase().includes(q) ||
          (d.title && d.title.toLowerCase().includes(q)) ||
          d.id.toLowerCase().includes(q)
      );
    }

    if (approvalFilter !== 'All') {
      list = list.filter((d) => d.approval_status === approvalFilter);
    }

    if (indexingFilter !== 'All') {
      list = list.filter((d) => d.indexing_status === indexingFilter);
    }

    list.sort((a, b) => {
      if (sortBy === 'updated') {
        const timeA = new Date(a.updated_at || a.created_at || 0).getTime();
        const timeB = new Date(b.updated_at || b.created_at || 0).getTime();
        return timeB - timeA;
      }
      if (sortBy === 'filename') {
        return a.filename.localeCompare(b.filename);
      }
      if (sortBy === 'version') {
        return (b.approval_version || 0) - (a.approval_version || 0);
      }
      if (sortBy === 'sections') {
        return (b.section_count || 0) - (a.section_count || 0);
      }
      return 0;
    });

    return list;
  }, [documents, searchQuery, approvalFilter, indexingFilter, sortBy]);

  // Index approved document to pgvector
  const handleIndexDocument = async (doc: RagGovernanceDocument) => {
    if (doc.approval_status !== 'approved') {
      setNotification({
        type: 'error',
        message: `"${doc.filename}" must be approved via Review Sections before indexing to pgvector.`
      });
      return;
    }

    setIndexingDocId(doc.id);
    setNotification({
      type: 'info',
      message: `Indexing "${doc.filename}" into pgvector (cold starts and embedding generation may take up to a minute)...`
    });

    try {
      const res = await indexRagDocument(doc.id);
      const chunkNote =
        typeof res.chunk_count === 'number' ? ` (${res.chunk_count} chunks indexed)` : '';
      setNotification({
        type: 'success',
        message:
          res.message ||
          `Indexed "${doc.filename}" to pgvector successfully${chunkNote}. Document RAG — Groq can now retrieve approved sections.`
      });
      await loadDocuments();
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Indexing failed.';
      setNotification({
        type: 'error',
        message: `Indexing failed for "${doc.filename}": ${msg}`
      });
      await loadDocuments();
    } finally {
      setIndexingDocId(null);
    }
  };

  if (!isAdmin) {
    return (
      <AppLayout
        title="Knowledge / Docs — Restricted"
        subtitle="Document RAG governance is restricted to Platform Administrators."
      >
        <div className="bg-white border border-[#ece7dc] rounded-2xl p-8 max-w-xl mx-auto text-center shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto mb-4">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="font-heading font-semibold text-lg text-[#092b1e]">
            Administrator Clearance Required
          </h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            Document ingestion, section approval, indexing, rejection, and revocation are strictly
            restricted to Platform Administrators. Use <strong>Fin AI → Document RAG — Groq</strong>{' '}
            to ask questions against documents authorized for your role.
          </p>
          <div className="mt-5 flex justify-center gap-2.5">
            <Button variant="emerald" size="sm" onClick={() => navigate('/app/assistant')}>
              Open Fin AI Assistant
            </Button>
            <Button variant="outline" size="sm" onClick={() => navigate('/app')}>
              Return to Dashboard
            </Button>
          </div>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout
      title="Knowledge / Docs — Document RAG Governance"
      subtitle="Upload, review sections, approve role clearances, and index documents for Document RAG — Groq."
    >
      {/* Governed RAG Pipeline Banner */}
      <div className="p-4 rounded-2xl bg-[#f0f8f4] border border-[#aee3cb] flex items-start gap-3.5 mb-6 text-xs text-[#0d4d38] shadow-2xs">
        <BookOpen className="w-5 h-5 text-[#0d5941] shrink-0 mt-0.5" />
        <div className="flex-1">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h4 className="font-semibold text-sm text-[#093828]">
              Governed Document RAG Pipeline (FastAPI + pgvector)
            </h4>
            <span className="text-[10px] font-mono font-bold uppercase tracking-wider bg-[#dcfce7] text-[#0d5941] px-2 py-0.5 rounded border border-[#bbf7d0]">
              Admin Review Required
            </span>
          </div>
          <p className="mt-1 leading-relaxed text-[#145a44]">
            Documents uploaded here are staged as <strong>Pending Approval</strong> on the deployed
            FastAPI RAG service. Review every parsed section, resolve any classifier quarantines,
            assign permitted roles, and run <strong>Index to pgvector</strong> so approved sections
            become retrievable in <strong>Document RAG — Groq</strong> mode.
          </p>
        </div>
      </div>

      {/* Action Notification Banner */}
      {notification && (
        <div
          className={`p-3.5 rounded-xl mb-5 flex items-center justify-between text-xs transition-all ${
            notification.type === 'success'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
              : notification.type === 'error'
              ? 'bg-red-50 border border-red-200 text-red-900'
              : 'bg-blue-50 border border-blue-200 text-blue-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === 'success' && (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            {notification.type === 'error' && (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            {notification.type === 'info' && <Info className="w-4 h-4 text-blue-600 shrink-0" />}
            <span className="font-medium">{notification.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search, Filter & Controls Bar */}
      <div className="bg-white border border-[#ece7dc] rounded-2xl p-4 shadow-2xs mb-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Search Input */}
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search documents by filename or ID..."
              className="w-full pl-9 pr-3.5 py-2 text-xs bg-[#faf8f4] border border-[#e5dfd2] rounded-xl focus:outline-none focus:ring-1 focus:ring-[#0d5941] focus:border-[#0d5941] text-slate-800 placeholder:text-slate-400 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          {/* Filter & Action Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Approval Status Filter */}
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <span className="text-[11px] font-medium hidden sm:inline">Approval:</span>
              <select
                value={approvalFilter}
                onChange={(e) => setApprovalFilter(e.target.value)}
                className="text-xs bg-[#faf8f4] border border-[#e5dfd2] rounded-xl px-2.5 py-1.5 text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#0d5941] cursor-pointer"
                aria-label="Filter by approval status"
              >
                <option value="All">All Approvals</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="revoked">Revoked</option>
                <option value="superseded">Superseded</option>
              </select>
            </div>

            {/* Indexing Status Filter */}
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <span className="text-[11px] font-medium hidden sm:inline">Indexing:</span>
              <select
                value={indexingFilter}
                onChange={(e) => setIndexingFilter(e.target.value)}
                className="text-xs bg-[#faf8f4] border border-[#e5dfd2] rounded-xl px-2.5 py-1.5 text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#0d5941] cursor-pointer"
                aria-label="Filter by indexing status"
              >
                <option value="All">All Indexing</option>
                <option value="not_indexed">Not Indexed</option>
                <option value="indexing">Indexing</option>
                <option value="indexed">Indexed</option>
                <option value="failed">Failed</option>
                <option value="stale">Stale</option>
              </select>
            </div>

            {/* Sort Select */}
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <span className="text-[11px] font-medium hidden sm:inline">Sort:</span>
              <select
                value={sortBy}
                onChange={(e) =>
                  setSortBy(e.target.value as 'updated' | 'filename' | 'version' | 'sections')
                }
                className="text-xs bg-[#faf8f4] border border-[#e5dfd2] rounded-xl px-2.5 py-1.5 text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#0d5941] cursor-pointer"
                aria-label="Sort documents"
              >
                <option value="updated">Recently Updated</option>
                <option value="filename">Filename (A-Z)</option>
                <option value="version">Approval Version</option>
                <option value="sections">Most Sections</option>
              </select>
            </div>

            {/* Refresh Button */}
            <Button
              variant="outline"
              size="sm"
              onClick={loadDocuments}
              disabled={isLoading}
              title="Refresh document list from FastAPI RAG backend"
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>

            {/* Upload Document Button */}
            <Button
              variant="emerald"
              size="sm"
              onClick={() => setIsUploadModalOpen(true)}
              leftIcon={<Upload className="w-3.5 h-3.5" />}
            >
              Upload Document
            </Button>
          </div>
        </div>

        {/* Results Counter */}
        <div className="mt-3 pt-2.5 border-t border-[#f4f0e6] flex items-center justify-between text-[11px] text-slate-500 flex-wrap gap-2">
          {fetchError ? (
            <span className="text-red-700 font-medium flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 text-red-600 flex-shrink-0" />
              <span>RAG backend request failed — document list unavailable</span>
            </span>
          ) : isLoading ? (
            <span className="text-slate-500 flex items-center gap-1.5">
              <RefreshCw className="w-3 h-3 text-[#0d5941] animate-spin flex-shrink-0" />
              <span>Loading governed documents from deployed FastAPI RAG backend...</span>
            </span>
          ) : (
            <span>
              Showing <strong className="text-slate-800">{filteredDocuments.length}</strong> of{' '}
              <strong className="text-slate-800">{documents.length}</strong> governed documents
            </span>
          )}
          <span className="font-mono text-[10px] text-slate-400">
            Clearance: <strong className="text-[#0d5941]">Platform Administrator (Supabase JWT)</strong>
          </span>
        </div>
      </div>

      {/* Main Content Area */}
      {isLoading ? (
        <LoadingState message="Connecting to the deployed FastAPI Document RAG backend (initial cold start may take up to a minute)..." />
      ) : fetchError ? (
        <div className="space-y-4">
          <ErrorState
            title="Unable to Load Governed Documents"
            message={fetchError}
            onRetry={loadDocuments}
          />
          {fetchError.toLowerCase().includes('sign in') && (
            <div className="flex justify-center -mt-2">
              <Button variant="emerald" size="sm" onClick={() => navigate('/login')}>
                Sign In Again
              </Button>
            </div>
          )}
        </div>
      ) : documents.length === 0 ? (
        <EmptyState
          title="No Governed Documents Found"
          description="Upload a PDF, DOCX, or TXT policy document to stage sections for Administrator review, role approval, and pgvector indexing."
          actionLabel="Upload First Document"
          onAction={() => setIsUploadModalOpen(true)}
          icon={<FileText className="w-7 h-7 text-[#0d5941]" />}
        />
      ) : filteredDocuments.length === 0 ? (
        <div className="bg-white border border-[#ece7dc] rounded-2xl p-8 text-center">
          <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <h4 className="font-semibold text-sm text-slate-800">No matching documents</h4>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            No governed documents match your current search or status filters.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSearchQuery('');
              setApprovalFilter('All');
              setIndexingFilter('All');
            }}
          >
            Clear Filters
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
          {filteredDocuments.map((doc) => {
            const isIndexingThis = indexingDocId === doc.id || doc.indexing_status === 'indexing';
            const canIndex = doc.approval_status === 'approved' && !isIndexingThis;
            const canReject =
              doc.approval_status === 'pending' || doc.approval_status === 'superseded';
            const canRevoke =
              doc.approval_status === 'approved' || doc.indexing_status === 'indexed';

            return (
              <div
                key={doc.id}
                className="bg-white border border-[#ece7dc] rounded-2xl p-5 shadow-2xs flex flex-col justify-between hover:shadow-md hover:border-[#0d5941]/30 transition-all"
              >
                <div>
                  {/* Status Badges Header */}
                  <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {renderApprovalBadge(doc.approval_status)}
                      {renderIndexingBadge(doc.indexing_status)}
                    </div>
                    <span className="text-[10px] font-mono font-semibold text-slate-600 bg-[#faf8f4] px-2 py-0.5 rounded border border-[#e5dfd2]">
                      Approval v{doc.approval_version}
                    </span>
                  </div>

                  {/* Document Filename */}
                  <div className="flex items-start gap-2 mb-2">
                    <FileText className="w-4 h-4 text-[#0d5941] shrink-0 mt-0.5" />
                    <h3
                      className="font-heading font-semibold text-base text-[#092b1e] leading-snug break-all"
                      title={doc.filename}
                    >
                      {doc.filename}
                    </h3>
                  </div>

                  {/* Metadata Row */}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-3">
                    <span className="font-mono text-slate-700 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200">
                      {doc.section_count} {doc.section_count === 1 ? 'section' : 'sections'}
                    </span>

                    {doc.quarantined_section_count > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                        <AlertTriangle className="w-3 h-3 text-amber-600" />
                        {doc.quarantined_section_count} quarantined
                      </span>
                    )}

                    {typeof doc.chunk_count === 'number' && doc.chunk_count > 0 && (
                      <span className="font-mono text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                        {doc.chunk_count} chunks
                      </span>
                    )}

                    {doc.file_size_bytes != null && doc.file_size_bytes > 0 && (
                      <span>{formatFileSize(doc.file_size_bytes)}</span>
                    )}
                  </div>

                  {/* Decision Reason */}
                  {doc.decision_reason && (
                    <div className="mb-3 p-2.5 rounded-xl bg-[#faf8f4] border border-[#e5dfd2] text-[11px] text-slate-700">
                      <span className="font-semibold text-slate-800">Decision Reason: </span>
                      <span>{doc.decision_reason}</span>
                    </div>
                  )}

                  {/* Indexing Error */}
                  {doc.indexing_status === 'failed' && doc.error_message && (
                    <div className="mb-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-[11px] text-red-800 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <span className="line-clamp-2">{doc.error_message}</span>
                    </div>
                  )}
                </div>

                {/* Card Action Footer */}
                <div className="pt-3 border-t border-[#f5f2ea] space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-3 h-3" />
                      <span>Updated {formatDate(doc.updated_at || doc.created_at)}</span>
                    </div>
                    {doc.indexed_at && <span>Indexed {formatDate(doc.indexed_at)}</span>}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setReviewDocId(doc.id)}
                      leftIcon={<ClipboardCheck className="w-3.5 h-3.5" />}
                    >
                      Review Sections
                    </Button>

                    <Button
                      variant="emerald"
                      size="sm"
                      onClick={() => handleIndexDocument(doc)}
                      disabled={!canIndex}
                      title={
                        doc.approval_status !== 'approved'
                          ? 'Approve sections before indexing to pgvector'
                          : 'Index approved sections into pgvector'
                      }
                      leftIcon={
                        <Database className={`w-3.5 h-3.5 ${isIndexingThis ? 'animate-pulse' : ''}`} />
                      }
                    >
                      {isIndexingThis ? 'Indexing...' : 'Index to pgvector'}
                    </Button>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canReject}
                      onClick={() => setDecisionModalState({ action: 'reject', document: doc })}
                      title={
                        canReject
                          ? 'Reject this pending document with a mandatory reason'
                          : 'Only pending documents can be rejected'
                      }
                      leftIcon={<Ban className="w-3.5 h-3.5 text-red-600" />}
                    >
                      Reject
                    </Button>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canRevoke}
                      onClick={() => setDecisionModalState({ action: 'revoke', document: doc })}
                      title={
                        canRevoke
                          ? 'Revoke this document and invalidate retrieval access'
                          : 'Only approved or indexed documents can be revoked'
                      }
                      leftIcon={<ShieldOff className="w-3.5 h-3.5 text-rose-700" />}
                    >
                      Revoke
                    </Button>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={doc.indexing_status === 'indexing' || isIndexingThis}
                      onClick={() => setDeleteTargetDoc(doc)}
                      title={
                        doc.indexing_status === 'indexing' || isIndexingThis
                          ? 'Cannot delete while document is actively indexing'
                          : 'Permanently delete this document, its sections, chunks, and stored file'
                      }
                      leftIcon={<Trash2 className="w-3.5 h-3.5 text-red-600" />}
                      className="border-red-200 text-red-700 hover:bg-red-50 hover:border-red-300"
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* UPLOAD DOCUMENT MODAL (POST /api/v1/ingest with file only) */}
      {isUploadModalOpen && (
        <UploadRagDocumentModal
          onClose={() => setIsUploadModalOpen(false)}
          onIngested={async (result) => {
            await loadDocuments();
            setNotification({
              type: 'success',
              message: result.duplicate
                ? `Duplicate detected for "${result.filename}" (${result.approval_status}, ${result.section_count} sections).`
                : `Ingested "${result.filename}" as ${result.approval_status} (${result.section_count} sections, ${result.quarantined_section_count} quarantined). Review & approve before indexing.`
            });
          }}
          onOpenReview={(docId) => {
            setIsUploadModalOpen(false);
            setReviewDocId(docId);
          }}
        />
      )}

      {/* SECTION REVIEW & APPROVAL MODAL */}
      {reviewDocId && (
        <SectionReviewModal
          documentId={reviewDocId}
          onClose={() => setReviewDocId(null)}
          onApproved={async (docName) => {
            setReviewDocId(null);
            setNotification({
              type: 'success',
              message: `Section decisions saved and "${docName}" is approved. Click "Index to pgvector" to publish approved sections to Document RAG — Groq.`
            });
            await loadDocuments();
          }}
        />
      )}

      {/* REJECT / REVOKE MANDATORY DECISION REASON MODAL */}
      {decisionModalState && (
        <DecisionReasonModal
          action={decisionModalState.action}
          document={decisionModalState.document}
          onClose={() => setDecisionModalState(null)}
          onSuccess={async (action, docName) => {
            setDecisionModalState(null);
            setNotification({
              type: 'success',
              message:
                action === 'reject'
                  ? `Document "${docName}" was rejected.`
                  : `Document "${docName}" was revoked and removed from active retrieval.`
            });
            await loadDocuments();
          }}
        />
      )}

      {/* PERMANENT DELETE CONFIRMATION MODAL */}
      {deleteTargetDoc && (
        <DeleteDocumentModal
          document={deleteTargetDoc}
          onClose={() => setDeleteTargetDoc(null)}
          onDeleted={async (deletedDoc) => {
            setDeleteTargetDoc(null);
            if (reviewDocId === deletedDoc.id) {
              setReviewDocId(null);
            }
            setDocuments((prev) => prev.filter((item) => item.id !== deletedDoc.id));
            setNotification({
              type: 'success',
              message: `Permanently deleted "${deletedDoc.filename}" along with its sections, pgvector chunks, and stored file.`
            });
            await loadDocuments();
          }}
        />
      )}
    </AppLayout>
  );
};

// =============================================================================
// SUB-COMPONENT: UploadRagDocumentModal (POST /api/v1/ingest — file field only)
// =============================================================================
interface UploadRagDocumentModalProps {
  onClose: () => void;
  onIngested: (result: RagIngestResult) => Promise<void>;
  onOpenReview: (documentId: string) => void;
}

const UploadRagDocumentModal: React.FC<UploadRagDocumentModalProps> = ({
  onClose,
  onIngested,
  onOpenReview
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [ingestResult, setIngestResult] = useState<RagIngestResult | null>(null);

  const handleFileChange = (selected: File | null) => {
    setIngestResult(null);
    if (!selected) {
      setFile(null);
      return;
    }

    const ext = selected.name.split('.').pop()?.toLowerCase() || '';
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      setErrorMessage(
        `Unsupported file format: .${ext}. Please select a PDF, DOCX, or TXT document.`
      );
      setFile(null);
      return;
    }

    if (selected.size > MAX_FILE_SIZE_BYTES) {
      setErrorMessage(
        `File size (${(selected.size / (1024 * 1024)).toFixed(2)} MB) exceeds the 10 MB limit.`
      );
      setFile(null);
      return;
    }

    setErrorMessage(null);
    setFile(selected);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setErrorMessage('Please select a PDF, DOCX, or TXT file to upload.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const result = await ingestRagDocument(file);
      setIngestResult(result);
      await onIngested(result);
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Document ingest failed.';
      setErrorMessage(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-[#ece7dc] rounded-2xl max-w-lg w-full shadow-2xl my-8 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#ece7dc] flex items-center justify-between bg-[#faf8f4]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#ecfdf5] border border-[#a7f3d0] flex items-center justify-center text-[#0d5941]">
              <Upload className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-heading font-semibold text-base text-[#092b1e]">
                Upload Document for RAG Review
              </h3>
              <p className="text-[11px] text-slate-500">
                PDF, DOCX, or TXT up to 10 MB · Staged as Pending Approval
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer disabled:opacity-50"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {ingestResult ? (
          <div className="p-6 space-y-4">
            {ingestResult.duplicate ? (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-950">Duplicate Document Detected</p>
                  <p className="mt-0.5 text-[11px] text-amber-800">
                    {ingestResult.message ||
                      'An identical document already exists in the governance store. Showing its current status below.'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-emerald-950">Document Staged for Approval</p>
                  <p className="mt-0.5 text-[11px] text-emerald-800">
                    {ingestResult.message ||
                      'Parsed sections are staged and await Administrator review before pgvector indexing.'}
                  </p>
                </div>
              </div>
            )}

            <div className="bg-[#faf8f4] border border-[#e5dfd2] rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Filename</span>
                <span className="font-semibold text-[#092b1e] truncate max-w-[260px]">
                  {ingestResult.filename}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Approval Status</span>
                {renderApprovalBadge(ingestResult.approval_status)}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Sections Parsed</span>
                <span className="font-mono font-semibold text-slate-800">
                  {ingestResult.section_count}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Quarantined Sections</span>
                <span
                  className={`font-mono font-semibold px-2 py-0.5 rounded ${
                    ingestResult.quarantined_section_count > 0
                      ? 'bg-amber-100 text-amber-900 border border-amber-200'
                      : 'text-emerald-700'
                  }`}
                >
                  {ingestResult.quarantined_section_count}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <Button variant="outline" size="sm" onClick={onClose}>
                Close
              </Button>
              <Button
                variant="emerald"
                size="sm"
                onClick={() => onOpenReview(ingestResult.document_id)}
                leftIcon={<ClipboardCheck className="w-3.5 h-3.5" />}
              >
                Review Sections Now
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            {errorMessage && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Select Document File <span className="text-red-500">*</span>
              </label>
              <div
                className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors ${
                  file
                    ? 'border-[#0d5941] bg-[#f0f8f4]'
                    : 'border-[#ded8cb] hover:border-[#0d5941]/50 bg-[#faf8f4]'
                }`}
              >
                <input
                  type="file"
                  id="rag-governance-file-input"
                  className="hidden"
                  accept=".pdf,.docx,.txt"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                  disabled={isSubmitting}
                />
                <label
                  htmlFor="rag-governance-file-input"
                  className="cursor-pointer flex flex-col items-center justify-center"
                >
                  {file ? (
                    <div className="flex items-center gap-3 text-left">
                      <FileCheck className="w-7 h-7 text-[#0d5941] shrink-0" />
                      <div>
                        <p className="text-xs font-semibold text-[#092b1e] truncate max-w-[280px]">
                          {file.name}
                        </p>
                        <p className="text-[10px] text-slate-500 font-mono">
                          {formatFileSize(file.size)} · Click to change file
                        </p>
                      </div>
                    </div>
                  ) : (
                    <>
                      <Upload className="w-6 h-6 text-slate-400 mb-1.5" />
                      <span className="text-xs font-medium text-slate-700">
                        Click to choose a PDF, DOCX, or TXT file
                      </span>
                      <span className="text-[10px] text-slate-400 mt-0.5">
                        Uploaded file is parsed into sections and held in pending approval
                      </span>
                    </>
                  )}
                </label>
              </div>
            </div>

            {isSubmitting && (
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                <span>
                  Uploading to FastAPI RAG ingest pipeline and parsing sections (cold starts may
                  take up to a minute)...
                </span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <Button variant="outline" size="sm" onClick={onClose} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="emerald"
                size="sm"
                disabled={!file || isSubmitting}
                leftIcon={<Upload className="w-3.5 h-3.5" />}
              >
                {isSubmitting ? 'Uploading...' : 'Upload & Stage for Review'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

// =============================================================================
// SUB-COMPONENT: SectionReviewModal (GET /documents/{id} + POST /approve)
// =============================================================================
interface SectionDraftState {
  review_status: RagSectionReviewStatus;
  approved_roles: RagAllowedRole[];
  quarantine_resolution_reason: string;
  exclusion_reason: string;
}

interface SectionReviewModalProps {
  documentId: string;
  onClose: () => void;
  onApproved: (docName: string) => Promise<void>;
}

const SectionReviewModal: React.FC<SectionReviewModalProps> = ({
  documentId,
  onClose,
  onApproved
}) => {
  const [doc, setDoc] = useState<RagGovernanceDocument | null>(null);
  const [sections, setSections] = useState<RagDocumentSection[]>([]);
  const [drafts, setDrafts] = useState<Record<string, SectionDraftState>>({});
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [decisionReason, setDecisionReason] = useState<string>('');

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const loadDetails = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const details = await getRagDocumentDetails(documentId);
      setDoc(details.document);
      setSections(details.sections);
      setDecisionReason(details.document.decision_reason || '');

      const initialDrafts: Record<string, SectionDraftState> = {};
      for (const sec of details.sections) {
        const defaultStatus: RagSectionReviewStatus =
          sec.review_status === 'excluded' ? 'excluded' : 'approved';
        const initialRoles: RagAllowedRole[] =
          sec.approved_roles.length > 0
            ? sec.approved_roles
            : sec.classifier_suggested_roles.length > 0
            ? sec.classifier_suggested_roles
            : ['admin'];

        initialDrafts[sec.id] = {
          review_status: defaultStatus,
          approved_roles: initialRoles,
          quarantine_resolution_reason: sec.quarantine_resolution_reason || '',
          exclusion_reason: sec.exclusion_reason || ''
        };
      }
      setDrafts(initialDrafts);
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Failed to load document sections.';
      setLoadError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [documentId]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  const updateDraft = (sectionId: string, patch: Partial<SectionDraftState>) => {
    setDrafts((prev) => ({
      ...prev,
      [sectionId]: {
        ...(prev[sectionId] || {
          review_status: 'approved',
          approved_roles: ['admin'],
          quarantine_resolution_reason: '',
          exclusion_reason: ''
        }),
        ...patch
      }
    }));
  };

  const toggleSectionRole = (sectionId: string, role: RagAllowedRole) => {
    const current = drafts[sectionId]?.approved_roles || [];
    const next = current.includes(role)
      ? current.filter((r) => r !== role)
      : [...current, role];
    updateDraft(sectionId, { approved_roles: next });
  };

  // Compute live validation errors across all sections
  const validationIssues = useMemo(() => {
    const issues: string[] = [];
    for (const sec of sections) {
      const label = sec.section_title
        ? `Section ${sec.section_index + 1} (${sec.section_title})`
        : `Section ${sec.section_index + 1}`;
      const d = drafts[sec.id];
      if (!d) {
        issues.push(`${label}: missing review decision.`);
        continue;
      }

      if (d.review_status === 'approved') {
        if (d.approved_roles.length === 0) {
          issues.push(`${label}: select at least one approved role.`);
        }
      } else if (d.review_status === 'excluded') {
        if (!d.exclusion_reason.trim()) {
          issues.push(`${label}: exclusion_reason is required to exclude this section.`);
        }
      }
    }
    return issues;
  }, [sections, drafts]);

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sections.length === 0) {
      setSubmitError('This document has no parsed sections to approve.');
      return;
    }
    if (validationIssues.length > 0) {
      setSubmitError(validationIssues[0]);
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const payload: RagApproveSectionsPayload = {
        section_decisions: sections.map((sec) => {
          const d = drafts[sec.id];
          const quarantineReason =
            d.review_status === 'approved' && sec.classifier_quarantined
              ? d.quarantine_resolution_reason.trim()
              : '';
          const exclusionReason =
            d.review_status === 'excluded' ? d.exclusion_reason.trim() : '';

          return {
            section_id: sec.id,
            review_status: d.review_status,
            approved_roles: d.review_status === 'approved' ? [...d.approved_roles] : [],
            quarantine_resolution_reason: quarantineReason || null,
            exclusion_reason: exclusionReason || null,
          };
        }),
        decision_reason: decisionReason.trim() || null,
      };

      await approveRagDocumentSections(documentId, payload);
      await onApproved(doc?.filename || 'Document');
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Failed to submit section approvals.';
      setSubmitError(msg);
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-[#ece7dc] rounded-2xl max-w-4xl w-full max-h-[90vh] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#ece7dc] flex items-center justify-between bg-[#faf8f4] shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Shield className="w-4 h-4 text-[#0d5941] shrink-0" />
              <h3 className="font-heading font-semibold text-base text-[#092b1e] truncate">
                Section Review &amp; Approval{doc ? `: ${doc.filename}` : ''}
              </h3>
            </div>
            {doc && (
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                {renderApprovalBadge(doc.approval_status)}
                {renderIndexingBadge(doc.indexing_status)}
                <span className="text-[10px] font-mono text-slate-500">
                  Approval v{doc.approval_version} · {sections.length} sections
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer disabled:opacity-50"
            aria-label="Close section review modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {isLoading ? (
          <div className="p-8">
            <LoadingState message="Loading parsed document sections from FastAPI..." />
          </div>
        ) : loadError ? (
          <div className="p-6">
            <ErrorState
              title="Unable to Load Document Sections"
              message={loadError}
              onRetry={loadDetails}
            />
          </div>
        ) : (
          <form onSubmit={handleApproveSubmit} className="flex flex-col flex-1 min-h-0">
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {submitError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              {sections.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 bg-[#faf8f4] border border-[#e5dfd2] rounded-xl">
                  No parsed sections were returned for this document.
                </div>
              ) : (
                sections.map((sec) => {
                  const d = drafts[sec.id] || {
                    review_status: 'approved' as RagSectionReviewStatus,
                    approved_roles: ['admin'] as RagAllowedRole[],
                    quarantine_resolution_reason: '',
                    exclusion_reason: ''
                  };
                  const isExpanded = Boolean(expandedSections[sec.id]);

                  return (
                    <div
                      key={sec.id}
                      className={`rounded-2xl border p-4 space-y-3 ${
                        sec.classifier_quarantined
                          ? 'bg-amber-50/40 border-amber-300'
                          : d.review_status === 'excluded'
                          ? 'bg-slate-50 border-slate-300'
                          : 'bg-white border-[#e5dfd2]'
                      }`}
                    >
                      {/* Section Header */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-[#093828] text-[#f1cd6b]">
                            Section {sec.section_index + 1}
                          </span>
                          <h4 className="text-xs font-semibold text-[#092b1e]">
                            {sec.section_title || 'Untitled Section'}
                          </h4>
                          {sec.page_number != null && (
                            <span className="text-[10px] font-mono text-slate-500 bg-[#faf8f4] border border-[#e5dfd2] px-1.5 py-0.5 rounded">
                              Page {sec.page_number}
                            </span>
                          )}
                          {sec.classifier_quarantined && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded">
                              <AlertTriangle className="w-3 h-3 text-amber-700" />
                              Classifier Quarantined
                            </span>
                          )}
                        </div>

                        {/* Review Status Selector ("approved" | "excluded") */}
                        <div className="inline-flex items-center bg-[#f1ede3] border border-[#ded8cb] rounded-xl p-0.5 text-[11px] shrink-0">
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => updateDraft(sec.id, { review_status: 'approved' })}
                            className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                              d.review_status === 'approved'
                                ? 'bg-[#0d5941] text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Approved
                          </button>
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => updateDraft(sec.id, { review_status: 'excluded' })}
                            className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                              d.review_status === 'excluded'
                                ? 'bg-slate-700 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Excluded
                          </button>
                        </div>
                      </div>

                      {/* Quarantine Notice */}
                      {sec.classifier_quarantined && (
                        <div className="p-2.5 rounded-xl bg-amber-100/70 border border-amber-300 text-[11px] text-amber-950 flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-semibold">Quarantine Notice: </span>
                            <span>
                              {sec.classifier_quarantine_reason ||
                                'Flagged by automated classifier for mandatory human review before approval.'}
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Section Content Preview */}
                      <div className="bg-[#faf8f4] border border-[#ece7dc] rounded-xl p-3">
                        <p
                          className={`text-[11px] text-slate-700 whitespace-pre-wrap leading-relaxed ${
                            isExpanded ? '' : 'line-clamp-3'
                          }`}
                        >
                          {sec.content || '(No text preview returned for this section.)'}
                        </p>
                        {sec.content && sec.content.length > 220 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSections((prev) => ({
                                ...prev,
                                [sec.id]: !prev[sec.id]
                              }))
                            }
                            className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[#0d5941] hover:underline cursor-pointer"
                          >
                            {isExpanded ? (
                              <>
                                <ChevronUp className="w-3 h-3" /> Show less
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3 h-3" /> Show full section text
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {/* Conditional Controls based on review_status */}
                      {d.review_status === 'approved' ? (
                        <div className="space-y-3">
                          {/* Role Checkboxes */}
                          <div>
                            <div className="flex items-center justify-between flex-wrap gap-1 mb-1.5">
                              <span className="text-[11px] font-semibold text-slate-700">
                                Approved Roles <span className="text-red-500">*</span>
                              </span>
                              {sec.classifier_suggested_roles.length > 0 && (
                                <span className="text-[10px] text-slate-500">
                                  Advisory classifier suggestion:{' '}
                                  <span className="font-mono">
                                    {sec.classifier_suggested_roles.join(', ')}
                                  </span>
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-[#faf8f4] border border-[#e5dfd2] rounded-xl p-2.5">
                              {VALID_RAG_ROLES.map((role) => (
                                <label
                                  key={role}
                                  className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={d.approved_roles.includes(role)}
                                    onChange={() => toggleSectionRole(sec.id, role)}
                                    disabled={isSubmitting}
                                    className="w-3.5 h-3.5 accent-[#0d5941] rounded cursor-pointer"
                                  />
                                  <span className="font-medium">{ROLE_LABELS[role]}</span>
                                </label>
                              ))}
                            </div>
                          </div>

                          {/* Optional Quarantine Resolution Reason */}
                          {sec.classifier_quarantined && (
                            <div>
                              <label className="block text-[11px] font-semibold text-amber-950 mb-1">
                                Quarantine Resolution Reason{' '}
                                <span className="text-amber-700/80 font-normal">(Optional)</span>
                              </label>
                              <input
                                type="text"
                                value={d.quarantine_resolution_reason}
                                onChange={(e) =>
                                  updateDraft(sec.id, {
                                    quarantine_resolution_reason: e.target.value
                                  })
                                }
                                placeholder="Optional note explaining why this quarantined section is safe to approve..."
                                disabled={isSubmitting}
                                className="w-full text-xs px-3 py-2 bg-white border border-amber-300 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-600 text-slate-800"
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        /* Mandatory Exclusion Reason */
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Exclusion Reason <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            value={d.exclusion_reason}
                            onChange={(e) =>
                              updateDraft(sec.id, { exclusion_reason: e.target.value })
                            }
                            placeholder="Explain why this section is excluded from RAG indexing..."
                            required
                            disabled={isSubmitting}
                            className="w-full text-xs px-3 py-2 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-1 focus:ring-[#0d5941] text-slate-800"
                          />
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Optional Document-level Decision Reason */}
              <div className="pt-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Document Decision Reason{' '}
                  <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <textarea
                  value={decisionReason}
                  onChange={(e) => setDecisionReason(e.target.value)}
                  rows={2}
                  disabled={isSubmitting}
                  placeholder="Optional audit note summarizing this approval review..."
                  className="w-full text-xs px-3 py-2 bg-[#faf8f4] border border-[#e5dfd2] rounded-xl focus:outline-none focus:ring-1 focus:ring-[#0d5941] text-slate-800"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-[#ece7dc] bg-[#faf8f4] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
              <div className="text-[11px] text-slate-500">
                {validationIssues.length > 0 ? (
                  <span className="text-amber-800 font-medium">
                    {validationIssues.length} required{' '}
                    {validationIssues.length === 1 ? 'field' : 'fields'} remaining before approval.
                  </span>
                ) : (
                  <span className="text-emerald-700 font-medium">
                    All {sections.length} section decisions are valid and ready to submit.
                  </span>
                )}
              </div>
              <div className="flex items-center justify-end gap-2.5">
                <Button variant="outline" size="sm" onClick={onClose} disabled={isSubmitting}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="emerald"
                  size="sm"
                  disabled={isSubmitting || sections.length === 0 || validationIssues.length > 0}
                  leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                >
                  {isSubmitting ? 'Submitting Approval...' : 'Submit Section Approvals'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

// =============================================================================
// SUB-COMPONENT: DecisionReasonModal (Reject & Revoke with mandatory reason)
// =============================================================================
interface DecisionReasonModalProps {
  action: 'reject' | 'revoke';
  document: RagGovernanceDocument;
  onClose: () => void;
  onSuccess: (action: 'reject' | 'revoke', docName: string) => Promise<void>;
}

const DecisionReasonModal: React.FC<DecisionReasonModalProps> = ({
  action,
  document,
  onClose,
  onSuccess
}) => {
  const [reason, setReason] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isRevoke = action === 'revoke';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setErrorMessage(`A decision reason is required to ${action} this document.`);
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      if (isRevoke) {
        await revokeRagDocument(document.id, reason.trim());
      } else {
        await rejectRagDocument(document.id, reason.trim());
      }
      await onSuccess(action, document.filename);
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : err instanceof Error
          ? err.message
          : `Failed to ${action} document.`;
      setErrorMessage(msg);
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-[#ece7dc] rounded-2xl p-6 max-w-md w-full shadow-xl">
        <div
          className={`w-10 h-10 rounded-full flex items-center justify-center mb-4 ${
            isRevoke ? 'bg-rose-100 text-rose-700' : 'bg-red-100 text-red-600'
          }`}
        >
          {isRevoke ? <ShieldOff className="w-5 h-5" /> : <Ban className="w-5 h-5" />}
        </div>

        <h3 className="font-heading font-semibold text-lg text-slate-900 mb-1.5">
          {isRevoke ? 'Revoke Approved Document' : 'Reject Document'}
        </h3>

        <p className="text-xs text-slate-600 leading-relaxed mb-4">
          {isRevoke ? (
            <>
              Revoking <strong className="text-slate-900">"{document.filename}"</strong> immediately
              invalidates its approval and removes it from Document RAG — Groq retrieval.
            </>
          ) : (
            <>
              Rejecting <strong className="text-slate-900">"{document.filename}"</strong> prevents
              it from being indexed or retrieved by Document RAG — Groq.
            </>
          )}
        </p>

        {errorMessage && (
          <div className="mb-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Decision Reason <span className="text-red-500">*</span>
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              required
              disabled={isSubmitting}
              placeholder={
                isRevoke
                  ? 'Document why this policy is being revoked...'
                  : 'Document why this staged upload is being rejected...'
              }
              className="w-full text-xs px-3 py-2 bg-[#faf8f4] border border-[#e5dfd2] rounded-xl focus:outline-none focus:ring-1 focus:ring-red-500 text-slate-800"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5">
            <Button variant="outline" size="sm" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!reason.trim() || isSubmitting}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {isSubmitting
                ? isRevoke
                  ? 'Revoking...'
                  : 'Rejecting...'
                : isRevoke
                ? 'Confirm Revoke'
                : 'Confirm Reject'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};

// =============================================================================
// SUB-COMPONENT: DeleteDocumentModal (Permanent DELETE /api/v1/documents/{id})
// =============================================================================
interface DeleteDocumentModalProps {
  document: RagGovernanceDocument;
  onClose: () => void;
  onDeleted: (deletedDocument: RagGovernanceDocument) => Promise<void>;
}

const DeleteDocumentModal: React.FC<DeleteDocumentModalProps> = ({
  document,
  onClose,
  onDeleted
}) => {
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleConfirmDelete = async () => {
    setIsDeleting(true);
    setErrorMessage(null);
    try {
      await deleteRagDocument(document.id);
      await onDeleted(document);
    } catch (err: unknown) {
      const msg =
        err instanceof DocumentRagError
          ? err.message
          : 'Unable to delete this document right now. Please try again.';
      setErrorMessage(msg);
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-[#ece7dc] rounded-2xl p-6 max-w-md w-full shadow-xl">
        <div className="w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-4">
          <Trash2 className="w-5 h-5" />
        </div>

        <h3 className="font-heading font-semibold text-lg text-slate-900 mb-1.5">
          Permanently Delete Document
        </h3>

        <p className="text-xs text-slate-600 leading-relaxed mb-3">
          Are you sure you want to permanently delete{' '}
          <strong className="text-slate-900 break-all">"{document.filename}"</strong>?
        </p>

        <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>
            This action cannot be undone. It permanently deletes the document record, all parsed
            sections, all pgvector chunks, and its stored file from Supabase.
          </span>
        </div>

        {errorMessage && (
          <div className="mb-4 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5">
          <Button variant="outline" size="sm" onClick={onClose} disabled={isDeleting}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={isDeleting || document.indexing_status === 'indexing'}
            onClick={handleConfirmDelete}
            leftIcon={<Trash2 className="w-3.5 h-3.5" />}
            className="bg-red-600 hover:bg-red-700 text-white"
          >
            {isDeleting ? 'Deleting...' : 'Delete Permanently'}
          </Button>
        </div>
      </div>
    </div>
  );
};
