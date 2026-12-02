/**
 * FinSight AI — RAG Architecture Types & Interfaces
 * Phase 1: Database Foundation & Core Extraction Engine
 */

export type RagDocumentStatus = 'pending' | 'indexing' | 'indexed' | 'failed';

export interface RagDocument {
  id: string;
  title: string;
  filename: string;
  file_extension: string;
  file_size_bytes: number;
  file_hash_sha256: string;
  category: string;
  version: string;
  description?: string | null;
  total_pages: number;
  chunk_count: number;
  status: RagDocumentStatus;
  error_message?: string | null;
  allowed_roles: string[];
  uploaded_by?: string | null;
  created_at: string;
  updated_at: string;
  indexed_at?: string | null;
}

export interface RagChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  page_number: number;
  content: string;
  char_count: number;
  token_estimate: number;
  embedding?: number[] | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface ParsedPage {
  pageNumber: number;
  text: string;
  charCount: number;
}

export interface ParsedDocument {
  totalPages: number;
  pages: ParsedPage[];
  fullText: string;
  metadata?: Record<string, unknown>;
}

export interface DocumentChunk {
  chunkIndex: number;
  pageNumber: number;
  content: string;
  charCount: number;
  tokenEstimate: number;
  metadata: Record<string, unknown>;
}

export interface ChunkingOptions {
  /** Target characters per chunk (default: 650, recommended 500-800) */
  targetChunkSize?: number;
  /** Overlap in characters between adjacent chunks (default: 100) */
  chunkOverlap?: number;
  /** Minimum characters to form a valid chunk (default: 50) */
  minChunkSize?: number;
  /** Optional parent document ID to embed in chunk metadata */
  documentId?: string;
  /** Optional custom metadata to merge into every chunk */
  customMetadata?: Record<string, unknown>;
}

export interface RagCitation {
  documentId: string;
  title: string;
  version: string;
  pageNumber: number | null;
  chunkId: string;
  snippet: string;
  similarity: number;
}

export interface RagRetrievedChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  page_number: number;
  content: string;
  char_count: number;
  token_estimate: number;
  metadata: Record<string, unknown>;
  similarity: number;
  document_title: string;
  document_category: string;
  document_version: string;
  document_allowed_roles: string[];
}

export interface RetrievalResult {
  query: string;
  chunks: RagRetrievedChunk[];
  citations: RagCitation[];
  groundingContextText: string;
  hasSufficientEvidence: boolean;
}

export interface RetrievalOptions {
  topK?: number;
  matchThreshold?: number;
  callerRole: string;
}

/**
 * Independent chat assistant modes supported by FinAiContext.
 * - 'gemini': Existing Fin AI Gemini assistant (/api/chat) — default.
 * - 'rag': Deployed Document RAG API (/api/v1/chat) powered by Groq.
 */
export type AssistantMode = 'gemini' | 'rag';

/**
 * Raw source payload returned by the deployed Document RAG API.
 * Internal identifiers (document_id, chunk_id) are stripped before UI rendering.
 */
export interface ExternalRagSourceRaw {
  source: string;
  page_number?: number | null;
  section_title?: string | null;
  document_id?: string | null;
  chunk_id?: string | null;
}

/**
 * Sanitized source reference safe for normal UI display.
 * Intentionally omits internal document_id and chunk_id values.
 */
export interface DocumentRagSource {
  source: string;
  pageNumber?: number | null;
  sectionTitle?: string | null;
}

export interface DocumentRagResponse {
  success: true;
  answer: string;
  sessionId?: string | null;
  sources: DocumentRagSource[];
}

export type DocumentRagErrorCode =
  | 'UNAUTHENTICATED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'SERVICE_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'VALIDATION_ERROR'
  | 'HTTP_ERROR';

export type RagApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'revoked'
  | 'superseded';

export type RagIndexingStatus =
  | 'not_indexed'
  | 'indexing'
  | 'indexed'
  | 'failed'
  | 'stale';

export type RagAllowedRole =
  | 'admin'
  | 'business_analyst'
  | 'risk_analyst'
  | 'customer';

export type RagSectionReviewStatus = 'approved' | 'excluded';

export interface RagGovernanceDocument {
  id: string;
  filename: string;
  title?: string | null;
  file_type?: string | null;
  file_size_bytes?: number | null;
  approval_status: RagApprovalStatus;
  indexing_status: RagIndexingStatus;
  approval_version: number;
  section_count: number;
  approved_section_count?: number;
  excluded_section_count?: number;
  quarantined_section_count: number;
  chunk_count?: number;
  decision_reason?: string | null;
  error_message?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  approved_at?: string | null;
  indexed_at?: string | null;
}

export interface RagDocumentSection {
  id: string;
  section_index: number;
  section_title?: string | null;
  page_number?: number | null;
  page_start?: number | null;
  page_end?: number | null;
  content: string;
  classifier_suggested_roles: RagAllowedRole[];
  classifier_quarantined: boolean;
  classifier_quarantine_reason?: string | null;
  classifier_sensitivity?: string | null;
  classifier_confidence?: number | null;
  review_status?: 'pending' | RagSectionReviewStatus;
  approved_roles: RagAllowedRole[];
  quarantine_resolution_reason?: string | null;
  exclusion_reason?: string | null;
}

export interface RagIngestResult {
  document_id: string;
  filename: string;
  approval_status: RagApprovalStatus;
  indexing_status: RagIndexingStatus;
  section_count: number;
  quarantined_section_count: number;
  duplicate: boolean;
  message?: string | null;
  document?: RagGovernanceDocument | null;
}

export interface RagSectionDecisionInput {
  section_id: string;
  review_status: RagSectionReviewStatus;
  approved_roles: RagAllowedRole[];
  quarantine_resolution_reason: string | null;
  exclusion_reason: string | null;
}

export interface RagApproveSectionsPayload {
  section_decisions: RagSectionDecisionInput[];
  decision_reason: string | null;
}

export interface RagApprovalActionResult {
  success: boolean;
  message?: string | null;
  document?: RagGovernanceDocument | null;
}

export interface RagIndexResult {
  success: boolean;
  message?: string | null;
  document_id?: string | null;
  chunk_count?: number | null;
  indexing_status?: RagIndexingStatus | null;
  document?: RagGovernanceDocument | null;
}

export interface RagDeleteResult {
  success: boolean;
  document_id?: string | null;
  message?: string | null;
}
