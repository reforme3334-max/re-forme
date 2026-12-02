import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarRange, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  CustomDayRange,
  formatExactDaysRangeLabel,
  getCustomDayRangeCount,
  normalizeCustomDayRange,
} from '../../lib/financeUtils';
import { getMoroccoNow, getMoroccoTodayStr } from '../../lib/timeUtils';

interface ExactDaysRangePickerProps {
  value: CustomDayRange;
  onChange: (next: CustomDayRange) => void;
  openTrigger?: number;
}

const WEEKDAYS_FR = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const MONTHS_FULL_FR = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
];

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function parseYmdToDate(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
}

export function ExactDaysRangePicker({
  value,
  onChange,
  openTrigger = 0,
}: ExactDaysRangePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<string | null>(null);
  const [hoverDay, setHoverDay] = useState<string | null>(null);
  const [viewCursor, setViewCursor] = useState<{ year: number; month: number }>(() => {
    const parsed = parseYmdToDate(value.endDate || value.startDate);
    const base = parsed || getMoroccoNow();
    return { year: base.getFullYear(), month: base.getMonth() };
  });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openTrigger > 0) {
      setIsOpen(true);
      setDraftStart(null);
      setHoverDay(null);
      const parsed = parseYmdToDate(value.endDate || value.startDate);
      if (parsed) {
        setViewCursor({ year: parsed.getFullYear(), month: parsed.getMonth() });
      }
    }
  }, [openTrigger]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setDraftStart(null);
        setHoverDay(null);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const normalized = useMemo(
    () => normalizeCustomDayRange(value) || { startDate: getMoroccoTodayStr(), endDate: getMoroccoTodayStr() },
    [value]
  );
  const dayCount = useMemo(() => getCustomDayRangeCount(normalized), [normalized]);
  const summaryLabel = useMemo(() => formatExactDaysRangeLabel(normalized), [normalized]);
  const todayStr = getMoroccoTodayStr();

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewCursor.year, viewCursor.month, 1);
    const daysInMonth = new Date(viewCursor.year, viewCursor.month + 1, 0).getDate();
    // Monday-first index (0 = Mon ... 6 = Sun)
    const leadingBlanks = (firstOfMonth.getDay() + 6) % 7;
    const cells: Array<{ ymd: string; day: number } | null> = [];
    for (let i = 0; i < leadingBlanks; i++) {
      cells.push(null);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${viewCursor.year}-${String(viewCursor.month + 1).padStart(2, '0')}-${String(
        d
      ).padStart(2, '0')}`;
      cells.push({ ymd, day: d });
    }
    return cells;
  }, [viewCursor.year, viewCursor.month]);

  const activeRangeBounds = useMemo(() => {
    if (draftStart) {
      const target = hoverDay || draftStart;
      return draftStart <= target
        ? { start: draftStart, end: target }
        : { start: target, end: draftStart };
    }
    return { start: normalized.startDate, end: normalized.endDate };
  }, [draftStart, hoverDay, normalized]);

  const handleDayClick = (ymd: string) => {
    if (!draftStart) {
      setDraftStart(ymd);
      setHoverDay(ymd);
      return;
    }
    const ordered =
      draftStart <= ymd
        ? { startDate: draftStart, endDate: ymd }
        : { startDate: ymd, endDate: draftStart };
    onChange(ordered);
    setDraftStart(null);
    setHoverDay(null);
  };

  const applyLastNDays = (days: number) => {
    const now = getMoroccoNow();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = new Date(end);
    start.setDate(end.getDate() - (days - 1));
    const next = { startDate: toYmd(start), endDate: toYmd(end) };
    onChange(next);
    setDraftStart(null);
    setHoverDay(null);
    setViewCursor({ year: end.getFullYear(), month: end.getMonth() });
  };

  const applyThisMonthToToday = () => {
    const now = getMoroccoNow();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    onChange({ startDate: toYmd(start), endDate: toYmd(end) });
    setDraftStart(null);
    setHoverDay(null);
    setViewCursor({ year: now.getFullYear(), month: now.getMonth() });
  };

  const handleStartInput = (nextStart: string) => {
    if (!nextStart) return;
    setDraftStart(null);
    const nextEnd = normalized.endDate < nextStart ? nextStart : normalized.endDate;
    onChange({ startDate: nextStart, endDate: nextEnd });
    const parsed = parseYmdToDate(nextStart);
    if (parsed) setViewCursor({ year: parsed.getFullYear(), month: parsed.getMonth() });
  };

  const handleEndInput = (nextEnd: string) => {
    if (!nextEnd) return;
    setDraftStart(null);
    const nextStart = normalized.startDate > nextEnd ? nextEnd : normalized.startDate;
    onChange({ startDate: nextStart, endDate: nextEnd });
    const parsed = parseYmdToDate(nextEnd);
    if (parsed) setViewCursor({ year: parsed.getFullYear(), month: parsed.getMonth() });
  };

  const shiftMonth = (delta: number) => {
    setViewCursor((prev) => {
      const d = new Date(prev.year, prev.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center gap-2 bg-white px-3 py-2 rounded-xl border border-primary-200 hover:border-primary-400 shadow-sm text-sm font-semibold text-slate-800 transition-colors cursor-pointer"
      >
        <CalendarRange className="h-4 w-4 text-primary-600 flex-shrink-0" />
        <span className="max-w-[230px] truncate tabular-nums">{summaryLabel}</span>
        <span className="px-1.5 py-0.5 text-[11px] font-bold rounded-md bg-primary-50 text-primary-700 border border-primary-100 tabular-nums">
          {dayCount} j
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-[332px] max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-xl border border-slate-200 p-4 z-50">
          {/* Exact start / end inputs */}
          <div className="grid grid-cols-2 gap-2.5 pb-3 mb-3 border-b border-slate-100">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Du
              </label>
              <input
                type="date"
                value={normalized.startDate}
                onChange={(e) => handleStartInput(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 border border-slate-200 rounded-lg focus:ring-2 focus:ring-primary-500 outline-none tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Au
              </label>
              <input
                type="date"
                value={normalized.endDate}
                onChange={(e) => handleEndInput(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 border border-slate-200 rounded-lg focus:ring-2 focus:ring-primary-500 outline-none tabular-nums"
              />
            </div>
          </div>

          {/* Quick multi-day presets */}
          <div className="flex flex-wrap items-center gap-1.5 mb-3">
            {[
              { days: 3, label: '3 j' },
              { days: 7, label: '7 j' },
              { days: 10, label: '10 j' },
              { days: 14, label: '14 j' },
              { days: 30, label: '30 j' },
            ].map((preset) => {
              const isPresetActive =
                normalized.endDate === todayStr && dayCount === preset.days && !draftStart;
              return (
                <button
                  key={preset.days}
                  type="button"
                  onClick={() => applyLastNDays(preset.days)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                    isPresetActive
                      ? 'bg-primary-600 text-white border-primary-600'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={applyThisMonthToToday}
              className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 transition-colors cursor-pointer ml-auto"
            >
              Début du mois
            </button>
          </div>

          {/* Calendar Month Navigation */}
          <div className="flex items-center justify-between pb-2 mb-2">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
              title="Mois précédent"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="text-center">
              <span className="text-sm font-black text-slate-900">
                {MONTHS_FULL_FR[viewCursor.month]} {viewCursor.year}
              </span>
              <p className="text-[11px] text-slate-400 font-medium">
                {draftStart
                  ? 'Cliquez sur la date de fin'
                  : 'Cliquez 2 dates pour fixer la durée'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
              title="Mois suivant"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* Weekday Headers */}
          <div className="grid grid-cols-7 gap-1 mb-1">
            {WEEKDAYS_FR.map((w, idx) => (
              <div
                key={`${w}-${idx}`}
                className="text-center text-[11px] font-bold text-slate-400 py-1"
              >
                {w}
              </div>
            ))}
          </div>

          {/* Days Grid */}
          <div className="grid grid-cols-7 gap-1">
            {calendarCells.map((cell, idx) => {
              if (!cell) {
                return <div key={`empty-${idx}`} className="h-8" />;
              }
              const isStart = cell.ymd === activeRangeBounds.start;
              const isEnd = cell.ymd === activeRangeBounds.end;
              const isInRange =
                cell.ymd > activeRangeBounds.start && cell.ymd < activeRangeBounds.end;
              const isToday = cell.ymd === todayStr;

              return (
                <button
                  key={cell.ymd}
                  type="button"
                  onClick={() => handleDayClick(cell.ymd)}
                  onMouseEnter={() => {
                    if (draftStart) setHoverDay(cell.ymd);
                  }}
                  className={`h-8 rounded-lg text-xs font-semibold transition-all cursor-pointer tabular-nums flex items-center justify-center ${
                    isStart || isEnd
                      ? 'bg-primary-600 text-white font-bold shadow-xs'
                      : isInRange
                      ? 'bg-primary-50 text-primary-900 border border-primary-100'
                      : isToday
                      ? 'bg-white text-primary-700 border border-primary-300 hover:bg-primary-50/40'
                      : 'bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          {/* Footer */}
          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 font-medium tabular-nums">
              {draftStart ? 'Sélection en cours…' : `${dayCount} jour${dayCount > 1 ? 's' : ''}`}
            </span>
            <button
              type="button"
              onClick={() => {
                setDraftStart(null);
                setHoverDay(null);
                setIsOpen(false);
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold cursor-pointer"
            >
              Appliquer
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
