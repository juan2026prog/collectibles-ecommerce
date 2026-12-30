import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ArrowRight } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeatureToggleContext';
import { filterAdminSearchEntries } from '../../config/adminNavigation';

// ═══════════════════════════════════════════════════════════
// AdminSearchGlobal — Ctrl+K / Cmd+K global search
// Usage: <AdminSearchGlobal /> — placed in AdminLayout
// ═══════════════════════════════════════════════════════════

export default function AdminSearchGlobal() {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { isSuperAdmin } = useAuth();
  const { features } = useFeatures();

  // Keyboard shortcut: Ctrl+K / Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsOpen((prev) => !prev);
      }
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [isOpen]);

  const results = useMemo(
    () => filterAdminSearchEntries(query, { isSuperAdmin, features }),
    [query, isSuperAdmin, features]
  );

  const handleSelect = useCallback(
    (path: string) => {
      navigate(path);
      setIsOpen(false);
    },
    [navigate]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((prev) => Math.min(prev + 1, Math.max(0, results.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && results[selectedIdx]) {
      e.preventDefault();
      handleSelect(results[selectedIdx].path);
    }
  };

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[9990]"
        onClick={() => setIsOpen(false)}
        aria-hidden="true"
      />
      <div
        className="fixed inset-x-0 top-[15vh] z-[9991] flex justify-center px-4"
        role="dialog"
        aria-modal="true"
        aria-label="Buscador de herramientas administrativas"
      >
        <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-200">
          <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100">
            <Search className="w-5 h-5 text-gray-400 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIdx(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Buscar herramienta, módulo o palabra clave (ej: DAC, Handy, Cupones)..."
              className="flex-1 text-sm outline-none placeholder:text-gray-400 text-gray-900"
              aria-label="Buscar en el panel administrativo"
            />
            <kbd className="text-[10px] font-mono font-bold text-gray-400 bg-gray-100 px-2 py-1 rounded">
              ESC
            </kbd>
          </div>

          <div className="max-h-[50vh] overflow-y-auto py-2" role="listbox">
            {results.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-gray-400">
                Sin resultados para "{query}"
              </p>
            ) : (
              results.map((r, i) => {
                const Icon = r.icon;
                const isSelected = i === selectedIdx;
                return (
                  <button
                    key={r.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(r.path)}
                    onMouseEnter={() => setSelectedIdx(i)}
                    className={`w-full flex items-center gap-3 px-5 py-2.5 text-left transition-colors ${
                      isSelected ? 'bg-[#f00856]/10 text-[#f00856]' : 'text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0 opacity-70" />
                    <div className="flex-1 min-w-0">
                      <span className="text-sm font-semibold block truncate">{r.label}</span>
                      <span className="text-[11px] text-gray-400 block truncate">{r.sectionLabel}</span>
                    </div>
                    {isSelected && <ArrowRight className="w-4 h-4 shrink-0 opacity-60" />}
                  </button>
                );
              })
            )}
          </div>

          <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-between text-[10px] text-gray-400 font-medium">
            <span>↑↓ para navegar · Enter para ir</span>
            <span>Ctrl+K / ⌘K</span>
          </div>
        </div>
      </div>
    </>
  );
}
