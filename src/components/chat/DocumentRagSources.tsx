import React from 'react';
import { BookOpen, FileText } from 'lucide-react';
import type { DocumentRagSource } from '../../types/rag';

interface DocumentRagSourcesProps {
  sources?: DocumentRagSource[];
  compact?: boolean;
}

/**
 * Renders visually distinct source references returned by the Document RAG API.
 * Displays filename, optional page number, and optional section title.
 * Never renders fabricated sources when the list is empty, and never exposes internal IDs.
 */
export const DocumentRagSources: React.FC<DocumentRagSourcesProps> = ({
  sources,
  compact = false,
}) => {
  if (!sources || sources.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Document RAG sources"
      className={`${
        compact ? 'mt-2.5 pt-2' : 'mt-3 pt-2.5'
      } border-t border-[#d8e6de] space-y-1.5`}
    >
      <div
        className={`flex items-center gap-1.5 font-semibold text-[#0d5941] ${
          compact ? 'text-[10px]' : 'text-[11px]'
        }`}
      >
        <BookOpen className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
        <span>Document Sources ({sources.length})</span>
      </div>

      <div
        className={
          compact
            ? 'space-y-1.5'
            : 'grid grid-cols-1 sm:grid-cols-2 gap-2'
        }
      >
        {sources.map((src, idx) => (
          <div
            key={`${src.source}-${src.pageNumber ?? 'na'}-${src.sectionTitle ?? 'na'}-${idx}`}
            className={`bg-[#f4f9f6] border border-[#cde3d7] border-l-2 border-l-[#0d5941] rounded-lg ${
              compact ? 'p-2 text-[10px]' : 'p-2.5 text-[11px]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0 font-semibold text-[#092b1e]">
                <FileText className="w-3 h-3 text-[#0d5941] shrink-0" />
                <span className="truncate" title={src.source}>
                  {src.source}
                </span>
              </div>

              {src.pageNumber != null && (
                <span className="text-[9.5px] text-[#0d5941] font-mono font-semibold bg-white border border-[#cde3d7] px-1.5 py-0.5 rounded shrink-0">
                  Page {src.pageNumber}
                </span>
              )}
            </div>

            {src.sectionTitle && (
              <p
                className={`mt-1 text-slate-600 truncate ${
                  compact ? 'text-[9.5px]' : 'text-[10px]'
                }`}
                title={src.sectionTitle}
              >
                Section: <span className="font-medium text-slate-700">{src.sectionTitle}</span>
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
