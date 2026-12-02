import React from 'react';
import { Sparkles, BookOpen } from 'lucide-react';
import type { AssistantMode } from '../../types/rag';

interface AssistantModeSelectorProps {
  mode: AssistantMode;
  onChange: (mode: AssistantMode) => void;
  compact?: boolean;
  disabled?: boolean;
}

/**
 * Shared mode selector for switching between:
 * 1. Fin AI — Gemini (default)
 * 2. Document RAG — Groq (deployed Document RAG API)
 */
export const AssistantModeSelector: React.FC<AssistantModeSelectorProps> = ({
  mode,
  onChange,
  compact = false,
  disabled = false,
}) => {
  return (
    <div
      role="tablist"
      aria-label="Assistant mode selector"
      className={`inline-flex items-center bg-[#f1ede3] border border-[#ded8cb] rounded-xl p-0.5 ${
        compact ? 'w-full grid grid-cols-2' : ''
      }`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'gemini'}
        disabled={disabled}
        onClick={() => onChange('gemini')}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-all cursor-pointer disabled:opacity-60 ${
          compact ? 'px-2 py-1.5 text-[11px]' : 'px-3 py-1.5 text-xs'
        } ${
          mode === 'gemini'
            ? 'bg-[#093828] text-[#f1cd6b] shadow-2xs'
            : 'text-slate-600 hover:text-[#092b1e] hover:bg-white/60'
        }`}
      >
        <Sparkles className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
        <span className="truncate">Fin AI — Gemini</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={mode === 'rag'}
        disabled={disabled}
        onClick={() => onChange('rag')}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-all cursor-pointer disabled:opacity-60 ${
          compact ? 'px-2 py-1.5 text-[11px]' : 'px-3 py-1.5 text-xs'
        } ${
          mode === 'rag'
            ? 'bg-[#0d5941] text-white shadow-2xs'
            : 'text-slate-600 hover:text-[#092b1e] hover:bg-white/60'
        }`}
      >
        <BookOpen className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
        <span className="truncate">Document RAG — Groq</span>
      </button>
    </div>
  );
};
