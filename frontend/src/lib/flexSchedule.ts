export interface FlexScheduleInput {
  now?: Date;
  cutoffWeekday?: string; // HH:mm, default '15:00'
  cutoffSaturday?: string; // HH:mm, default '13:00'
  operatingWeekdays?: number[]; // 0=Sun..6=Sat, default [1,2,3,4,5,6]
  holidays?: string[]; // 'YYYY-MM-DD'
  hasHolidayCalendar?: boolean;
}

export interface FlexScheduleResult {
  deliveryDateIso: string;
  canDeliverToday: boolean;
  cutoffPassed: boolean;
  activeCutoffTime: string;
  cutoffWeekday: string;
  cutoffSaturday: string;
  estimatedLabel: string;
  reason: 'within_cutoff' | 'cutoff_passed' | 'non_operating_day' | 'holiday';
  hasHolidayCalendar: boolean;
  isOperatingToday: boolean;
}

const WEEKDAY_NAMES_ES = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
];

function parseCutoffTime(raw: string | undefined, fallback: string): { hour: number; minute: number; formatted: string } {
  const value = (raw || fallback).trim();
  const [hStr, mStr] = value.split(':');
  const h = Number.parseInt(hStr || '', 10);
  const m = Number.parseInt(mStr || '0', 10);
  const hour = Number.isFinite(h) && h >= 0 && h <= 23 ? h : Number.parseInt(fallback.split(':')[0], 10);
  const minute = Number.isFinite(m) && m >= 0 && m <= 59 ? m : Number.parseInt(fallback.split(':')[1] || '0', 10);
  return {
    hour,
    minute,
    formatted: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export function parseFlexHolidaysSetting(raw?: string | null): { holidays: string[]; configured: boolean } {
  if (!raw || !raw.trim()) return { holidays: [], configured: false };
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return {
        holidays: parsed.map((d) => String(d).trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
        configured: true,
      };
    }
  } catch {
    // Comma-separated fallback
  }
  const list = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return { holidays: list, configured: list.length > 0 };
}

export function parseFlexOperatingWeekdays(raw?: string | null): number[] {
  const defaultWeekdays = [1, 2, 3, 4, 5, 6];
  if (!raw || !raw.trim()) return defaultWeekdays;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      return valid.length > 0 ? valid : defaultWeekdays;
    }
  } catch {
    const valid = raw
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    if (valid.length > 0) return valid;
  }
  return defaultWeekdays;
}

export function computeFlexScheduleFromSettings(
  settings: Record<string, string | undefined>,
  now?: Date
): FlexScheduleResult {
  const holidayRaw = settings['shipping_soydelivery_holidays'] ?? settings['shipping_holidays'];
  const { holidays, configured } = parseFlexHolidaysSetting(holidayRaw);
  const operatingWeekdays = parseFlexOperatingWeekdays(settings['shipping_soydelivery_operating_weekdays']);
  const cutoffWeekday = settings['shipping_soydelivery_cutoff_time'] || '15:00';
  const cutoffSaturday =
    settings['shipping_soydelivery_cutoff_saturday'] ||
    settings['shipping_soydelivery_cutoff_time_saturday'] ||
    '13:00';

  return computeFlexSchedule({
    now,
    cutoffWeekday,
    cutoffSaturday,
    operatingWeekdays,
    holidays,
    hasHolidayCalendar: configured,
  });
}

/**
 * Computes Flex processing and estimated delivery in America/Montevideo timezone.
 * - Mon-Fri cutoff: 15:00 (configurable)
 * - Saturday cutoff: 13:00 (configurable)
 * - Sundays & configured holidays: non-operating -> shifts to next available operating day.
 * - Never disables Flex after cutoff.
 */
export function computeFlexSchedule(input: FlexScheduleInput = {}): FlexScheduleResult {
  const now = input.now ?? new Date();
  const weekdayCut = parseCutoffTime(input.cutoffWeekday, '15:00');
  const saturdayCut = parseCutoffTime(input.cutoffSaturday, '13:00');
  const operatingWeekdays =
    input.operatingWeekdays && input.operatingWeekdays.length > 0
      ? input.operatingWeekdays
      : [1, 2, 3, 4, 5, 6];
  const holidays = new Set(input.holidays || []);
  const hasHolidayCalendar = !!input.hasHolidayCalendar || holidays.size > 0;

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Montevideo',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  });

  const parts: Record<string, number> = {};
  for (const p of formatter.formatToParts(now)) {
    if (p.type !== 'literal') parts[p.type] = parseInt(p.value, 10);
  }

  const hour = parts.hour === 24 ? 0 : parts.hour;
  const minute = parts.minute;
  const year = parts.year;
  const monthIdx = parts.month - 1;
  const day = parts.day;

  const todayUtc = new Date(Date.UTC(year, monthIdx, day, 12, 0, 0));
  const todayIso = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const todayWeekday = todayUtc.getUTCDay();

  const activeCut = todayWeekday === 6 ? saturdayCut : weekdayCut;
  const cutoffPassed = hour > activeCut.hour || (hour === activeCut.hour && minute >= activeCut.minute);

  const isOperatingToday = operatingWeekdays.includes(todayWeekday);
  const isTodayHoliday = holidays.has(todayIso);
  const canDeliverToday = isOperatingToday && !isTodayHoliday && !cutoffPassed;

  let offset = canDeliverToday ? 0 : 1;
  let targetIso = todayIso;
  let targetWeekday = todayWeekday;

  for (let i = 0; i < 30; i++) {
    const candidate = new Date(Date.UTC(year, monthIdx, day + offset, 12, 0, 0));
    const cIso = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, '0')}-${String(candidate.getUTCDate()).padStart(2, '0')}`;
    const cDay = candidate.getUTCDay();
    if (operatingWeekdays.includes(cDay) && !holidays.has(cIso)) {
      targetIso = cIso;
      targetWeekday = cDay;
      break;
    }
    offset++;
  }

  let reason: FlexScheduleResult['reason'] = 'within_cutoff';
  let estimatedLabel = '';

  if (canDeliverToday) {
    reason = 'within_cutoff';
    estimatedLabel = 'Entrega estimada hoy';
  } else if (isTodayHoliday) {
    reason = 'holiday';
    estimatedLabel = offset === 1 ? 'Entrega estimada mañana' : `Entrega estimada el ${WEEKDAY_NAMES_ES[targetWeekday]}`;
  } else if (!isOperatingToday) {
    reason = 'non_operating_day';
    estimatedLabel = offset === 1 ? 'Entrega estimada mañana' : `Entrega estimada el ${WEEKDAY_NAMES_ES[targetWeekday]}`;
  } else {
    reason = 'cutoff_passed';
    estimatedLabel = offset === 1 ? 'Entrega estimada mañana' : `Entrega estimada el ${WEEKDAY_NAMES_ES[targetWeekday]}`;
  }

  return {
    deliveryDateIso: targetIso,
    canDeliverToday,
    cutoffPassed,
    activeCutoffTime: activeCut.formatted,
    cutoffWeekday: weekdayCut.formatted,
    cutoffSaturday: saturdayCut.formatted,
    estimatedLabel,
    reason,
    hasHolidayCalendar,
    isOperatingToday,
  };
}
