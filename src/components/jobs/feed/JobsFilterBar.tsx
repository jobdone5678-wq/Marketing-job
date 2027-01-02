'use client';

import { useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import { Search, X, ChevronDown, Sparkles, Check, Loader2 } from 'lucide-react';
import { TechBadgeIcon } from '@/components/layout/tech-icons';
import { CountryFlag } from '@/components/ui/country-flag';
import {
  CATEGORY_LABELS,
  getCountryName,
  formatCount,
} from '@/lib/jobs/nextkinhr-formatters';
import type { FacetsData } from '@/lib/jobs/nextkinhr-types';

interface JobsFilterBarProps {
  facets?: FacetsData;
  activeQuery: string;
  activeCategory: string;
  activeWorkMode: string;
  activeCountries: string[];
  activeReality: string;
  activeSkill: string;
  onUpdateFilter: (key: string, value: string) => void;
  onToggleCountry: (code: string) => void;
  onRemoveFilter: (key: string) => void;
}

function facetOptions(counts: Record<string, number>, selected: string) {
  const options = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (selected && !(selected in counts)) options.unshift([selected, 0]);
  return options;
}

export function JobsFilterBar({
  facets,
  activeQuery,
  activeCategory,
  activeWorkMode,
  activeCountries,
  activeReality,
  activeSkill,
  onUpdateFilter,
  onToggleCountry,
  onRemoveFilter,
}: JobsFilterBarProps) {
  const catCounts = facets?.facets?.category || {};
  const modeCounts = facets?.facets?.work_mode || {};
  const skillCounts = facets?.facets?.skills || {};
  const countryCounts = facets?.facets?.countries || {};

  const quickSkills = Object.entries(skillCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-neutral-200/90 bg-white p-3 shadow-2xs dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
        {/* Search Input */}
        <form
          className="flex min-w-[220px] flex-1 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const query = new FormData(event.currentTarget).get('q');
            onUpdateFilter('q', typeof query === 'string' ? query.trim() : '');
          }}
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              key={activeQuery}
              name="q"
              aria-label="Search jobs"
              defaultValue={activeQuery}
              placeholder="Search by title, company, or keywords…"
              className="w-full rounded-lg border border-neutral-200 bg-neutral-50/70 py-1.5 pr-8 pl-8 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-400 focus:bg-white focus:outline-none dark:border-neutral-700/80 dark:bg-neutral-800/60 dark:text-neutral-100 dark:focus:border-neutral-600 dark:focus:bg-neutral-900"
            />
            {activeQuery && (
              <button
                type="button"
                onClick={() => onRemoveFilter('q')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                aria-label="Clear search query"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
          >
            Search
          </button>
        </form>

        {/* Quick Selects */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Specialization Filter */}
          <div className="relative inline-flex items-center">
            <select
              value={activeCategory}
              aria-label="Specialization"
              onChange={(e) => onUpdateFilter('category', e.target.value)}
              className="cursor-pointer appearance-none rounded-lg border border-neutral-200 bg-white py-1.5 pr-7 pl-2.5 text-xs font-medium text-neutral-800 shadow-2xs focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
            >
              <option value="">
                All Specializations {facets?.total ? `(${formatCount(facets.total)})` : ''}
              </option>
              {facetOptions(catCounts, activeCategory).map(([value, count]) => (
                <option key={value} value={value}>
                  {CATEGORY_LABELS[value] ?? value.replace(/_/g, ' ')}
                  {count ? ` (${formatCount(count)})` : ''}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 size-3 text-neutral-400" />
          </div>

          {/* Work Mode Filter */}
          <div className="relative inline-flex items-center">
            <select
              value={activeWorkMode}
              aria-label="Work mode"
              onChange={(e) => onUpdateFilter('work_mode', e.target.value)}
              className="cursor-pointer appearance-none rounded-lg border border-neutral-200 bg-white py-1.5 pr-7 pl-2.5 text-xs font-medium text-neutral-800 shadow-2xs focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
            >
              <option value="">Any Work Mode</option>
              {facetOptions(modeCounts, activeWorkMode).map(([value, count]) => (
                <option key={value} value={value}>
                  {value === 'remote' ? 'Remote' : value === 'hybrid' ? 'Hybrid' : 'Onsite'}
                  {count ? ` (${formatCount(count)})` : ''}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 size-3 text-neutral-400" />
          </div>

          {/* Country Filter (multi-select) */}
          <CountryMultiSelect
            countryCounts={countryCounts}
            activeCountries={activeCountries}
            onToggleCountry={onToggleCountry}
          />

          {/* Verified Fresh Toggle */}
          <button
            type="button"
            onClick={() => onUpdateFilter('reality', activeReality === 'fresh' ? '' : 'fresh')}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-2xs transition ${
              activeReality === 'fresh'
                ? 'border-emerald-500 bg-emerald-500/10 font-semibold text-emerald-600 dark:text-emerald-400'
                : 'border-neutral-200 bg-white text-neutral-600 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:text-white'
            }`}
            title="Filter for openings FreeHire classifies as fresh"
            aria-pressed={activeReality === 'fresh'}
          >
            <Sparkles className="size-3" />
            <span>Fresh only</span>
          </button>
        </div>
      </div>

      {/* Popular Tech Skills Pill Strip */}
      {quickSkills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-neutral-100 pt-2 dark:border-neutral-800">
          <span className="mr-1 text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
            Popular Skills:
          </span>
          {quickSkills.map(([skill, count]) => {
            const isSelected = activeSkill.toLowerCase() === skill.toLowerCase();
            return (
              <button
                key={skill}
                type="button"
                onClick={() => onUpdateFilter('skills', isSelected ? '' : skill)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs transition ${
                  isSelected
                    ? 'border border-neutral-900 bg-neutral-900 font-semibold text-white shadow-2xs dark:border-white dark:bg-white dark:text-neutral-900'
                    : 'border border-neutral-200 bg-white text-neutral-700 hover:border-neutral-400 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:border-neutral-500 dark:hover:text-white'
                }`}
                aria-pressed={isSelected}
              >
                <TechBadgeIcon skill={skill} />
                <span>{skill}</span>
                {count > 0 && (
                  <span className="text-[10px] opacity-70">({formatCount(count)})</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Multi-select country picker. Lets the candidate keep several countries active at
 * once (the feed sends them as a comma-separated union). The trigger summarises the
 * selection; the panel lists facet countries with a search box and check marks.
 */
function CountryMultiSelect({
  countryCounts,
  activeCountries,
  onToggleCountry,
}: {
  countryCounts: Record<string, number>;
  activeCountries: string[];
  onToggleCountry: (code: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const [isPending, startToggleTransition] = useTransition();
  const [optimisticCountries, setOptimistic] = useOptimistic(
    activeCountries,
    (current: string[], toggled: string) => {
      const lc = toggled.toLowerCase();
      const currentLc = current.map((c) => c.toLowerCase());
      return currentLc.includes(lc)
        ? current.filter((c) => c.toLowerCase() !== lc)
        : [...current, toggled];
    },
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const activeSet = new Set(optimisticCountries.map((c) => c.toLowerCase()));

  const options = Object.entries(countryCounts).sort((a, b) => b[1] - a[1]);
  for (const code of optimisticCountries) {
    if (!(code in countryCounts) && !options.some(([c]) => c.toLowerCase() === code.toLowerCase())) {
      options.unshift([code, 0]);
    }
  }
  const q = search.trim().toLowerCase();
  const filtered = q
    ? options.filter(
        ([code]) =>
          code.toLowerCase().includes(q) || getCountryName(code).toLowerCase().includes(q)
      )
    : options;

  const label =
    optimisticCountries.length === 0
      ? 'Worldwide'
      : optimisticCountries.length === 1
        ? getCountryName(optimisticCountries[0])
        : `${optimisticCountries.length} countries`;

  const handleToggle = (code: string) => {
    startToggleTransition(() => {
      setOptimistic(code);
      onToggleCountry(code);
    });
  };

  return (
    <div className="relative inline-flex items-center" ref={ref}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Filter by country"
        onClick={() => setOpen((v) => !v)}
        className={`flex cursor-pointer items-center gap-1.5 rounded-lg border py-1.5 pr-7 pl-2.5 text-xs font-medium shadow-2xs focus:outline-none ${
          optimisticCountries.length > 0
            ? 'border-neutral-400 bg-neutral-50 text-neutral-900 dark:border-neutral-500 dark:bg-neutral-800 dark:text-neutral-100'
            : 'border-neutral-200 bg-white text-neutral-800 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200'
        }`}
      >
        {optimisticCountries.length === 1 ? (
          <CountryFlag code={optimisticCountries[0]} name={label} className="size-3.5 shrink-0 rounded-sm" />
        ) : (
          <span aria-hidden="true">🌍</span>
        )}
        {label}
        {isPending && <Loader2 className="size-3 animate-spin text-neutral-400" />}
      </button>
      <ChevronDown className="pointer-events-none absolute right-2 size-3 text-neutral-400" />

      {open && (
        <div className="absolute top-full left-0 z-20 mt-1 w-64 rounded-lg border border-neutral-200 bg-white p-2 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search countries…"
            aria-label="Search countries"
            className="mb-2 w-full rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          />
          <div className="max-h-64 overflow-y-auto">
            {filtered.length === 0 && (
              <p className="px-2 py-3 text-center text-xs text-neutral-400">No countries found</p>
            )}
            {filtered.map(([code, count]) => {
              const selected = activeSet.has(code.toLowerCase());
              return (
                <button
                  key={code}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => handleToggle(code)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
                    selected ? 'font-semibold text-neutral-900 dark:text-neutral-100' : 'text-neutral-700 dark:text-neutral-300'
                  }`}
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center">
                    {selected && <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />}
                  </span>
                  <CountryFlag code={code} name={getCountryName(code)} className="size-4 shrink-0 rounded-sm" />
                  <span className="flex-1 truncate">
                    {getCountryName(code)}
                  </span>
                  {count > 0 && (
                    <span className="text-[10px] text-neutral-400">{formatCount(count)}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

