export interface FlexScheduleInput {
  now?: Date;
  cutoffWeekday?: string; // HH:mm, default '15:00'
  cutoffSaturday?: string; // HH:mm, default '13:00'
  operatingWeekdays?: number[]; // 0=Sun..6=Sat, default [1,2,3,4,5,6]
  holidays?: string[]; // 'YYYY-MM-DD'
  hasHolidayCalendar?: boolean;
  vendorCutoffTime?: string | null;
  vendorDispatchDays?: (string | number)[] | null;
  vendorPreparationDays?: number | null;
}

export function normalizeVendorDispatchWeekdays(days?: (string | number)[] | null): number[] | null {
  if (!Array.isArray(days) || days.length === 0) return null;
  const map: Record<string, number> = {
    domingo: 0, sun: 0, sunday: 0,
    lunes: 1, mon: 1, monday: 1,
    martes: 2, tue: 2, tuesday: 2,
    miercoles: 3, miércoles: 3, wed: 3, wednesday: 3,
    jueves: 4, thu: 4, thursday: 4,
    viernes: 5, fri: 5, friday: 5,
    sabado: 6, sábado: 6, sat: 6, saturday: 6,
  };
  const resolved = days
    .map((d) => {
      if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) return d;
      const key = String(d).trim().toLowerCase();
      if (/^[0-6]$/.test(key)) return Number(key);
      return map[key] ?? -1;
    })
    .filter((n) => n >= 0 && n <= 6);
  return resolved.length > 0 ? Array.from(new Set(resolved)) : null;
}

function minCutoffFormatted(opCutoff: { hour: number; minute: number; formatted: string }, vendorCutoff?: string | null) {
  if (!vendorCutoff || !/^\d{1,2}:\d{2}$/.test(vendorCutoff.trim())) return opCutoff;
  const [vh, vm] = vendorCutoff.trim().split(':').map(Number);
  const vMin = (vh || 0) * 60 + (vm || 0);
  const opMin = opCutoff.hour * 60 + opCutoff.minute;
  if (vMin < opMin) {
    return {
      hour: vh,
      minute: vm,
      formatted: `${String(vh).padStart(2, '0')}:${String(vm).padStart(2, '0')}`,
    };
  }
  return opCutoff;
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

export function resolveFlexGlobalStatusFromSettings(
  settings: Record<string, string | undefined>,
  globalProviders?: Record<string, boolean>
): { flexEnabled: boolean; activeProvider: 'soydelivery' | 'logibot' | 'none' } {
  const flexEnabled = settings['flex_enabled'] !== 'false';
  const rawActive = String(settings['flex_active_provider'] || 'soydelivery').trim().toLowerCase();
  if (!flexEnabled || rawActive === 'none') {
    return { flexEnabled: false, activeProvider: 'none' };
  }
  if (rawActive === 'logibot') {
    const logibotSettingOn = settings['shipping_logibot_enabled'] === 'true';
    const logibotProvOn = globalProviders ? globalProviders['logibot'] === true : true;
    return {
      flexEnabled: logibotSettingOn && logibotProvOn,
      activeProvider: logibotSettingOn && logibotProvOn ? 'logibot' : 'none',
    };
  }
  const sdSettingOn = settings['shipping_soydelivery_enabled'] !== 'false';
  const sdProvOn = globalProviders ? globalProviders['soydelivery'] !== false : true;
  return {
    flexEnabled: sdSettingOn && sdProvOn,
    activeProvider: sdSettingOn && sdProvOn ? 'soydelivery' : 'none',
  };
}

export function computeFlexScheduleFromSettings(
  settings: Record<string, string | undefined>,
  now?: Date
): FlexScheduleResult {
  const activeProvider = String(settings['flex_active_provider'] || 'soydelivery').trim().toLowerCase();
  const isLogibot = activeProvider === 'logibot';

  const holidayRaw = isLogibot
    ? (settings['shipping_logibot_holidays'] ?? settings['shipping_holidays'])
    : (settings['shipping_soydelivery_holidays'] ?? settings['shipping_holidays']);
  const { holidays, configured } = parseFlexHolidaysSetting(holidayRaw);
  const operatingWeekdays = parseFlexOperatingWeekdays(
    isLogibot ? settings['shipping_logibot_operating_weekdays'] : settings['shipping_soydelivery_operating_weekdays']
  );
  const cutoffWeekday =
    (isLogibot ? settings['shipping_logibot_cutoff_time'] : settings['shipping_soydelivery_cutoff_time']) || '15:00';
  const cutoffSaturday =
    (isLogibot
      ? settings['shipping_logibot_cutoff_saturday']
      : (settings['shipping_soydelivery_cutoff_saturday'] || settings['shipping_soydelivery_cutoff_time_saturday'])) ||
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
  const weekdayCut = minCutoffFormatted(parseCutoffTime(input.cutoffWeekday, '15:00'), input.vendorCutoffTime);
  const saturdayCut = minCutoffFormatted(parseCutoffTime(input.cutoffSaturday, '13:00'), input.vendorCutoffTime);
  const baseWeekdays =
    input.operatingWeekdays && input.operatingWeekdays.length > 0
      ? input.operatingWeekdays
      : [1, 2, 3, 4, 5, 6];
  const vendorDays = normalizeVendorDispatchWeekdays(input.vendorDispatchDays);
  const filteredWeekdays = vendorDays
    ? baseWeekdays.filter((d) => vendorDays.includes(d))
    : baseWeekdays;
  const operatingWeekdays = filteredWeekdays.length > 0 ? filteredWeekdays : baseWeekdays;
  const prepDays = Math.max(0, Number(input.vendorPreparationDays || 0));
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
  const canDeliverToday = prepDays === 0 && isOperatingToday && !isTodayHoliday && !cutoffPassed;

  let offset = canDeliverToday ? 0 : 1;
  let remainingPrep = prepDays;
  let targetIso = todayIso;
  let targetWeekday = todayWeekday;

  for (let i = 0; i < 45; i++) {
    const candidate = new Date(Date.UTC(year, monthIdx, day + offset, 12, 0, 0));
    const cIso = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, '0')}-${String(candidate.getUTCDate()).padStart(2, '0')}`;
    const cDay = candidate.getUTCDay();
    if (operatingWeekdays.includes(cDay) && !holidays.has(cIso)) {
      if (remainingPrep > 0) {
        remainingPrep--;
      } else {
        targetIso = cIso;
        targetWeekday = cDay;
        break;
      }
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
