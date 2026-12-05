import { URUGUAY_LOCATIONS } from '../utils/uruguayLocations';

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function matchLocationName(input: string, validList: string[]): string | null {
  const target = normalizeText(input);
  if (!target || !validList || validList.length === 0) return null;
  const exact = validList.find((loc) => normalizeText(loc) === target);
  if (exact) return exact;
  const partial = validList.find((loc) => {
    const norm = normalizeText(loc);
    return norm.includes(target) || target.includes(norm);
  });
  return partial || null;
}

export interface SavedAddressRecord {
  label?: string;
  street?: string;
  apartment?: string;
  city?: string;
  department?: string;
  barrio?: string;
  reference?: string;
  postal_code?: string;
  country?: string;
  ci?: string;
  phone?: string;
  recipient_name?: string;
}

export interface NormalizedAddress {
  label: string;
  street: string;
  apartment: string;
  city: string;
  department: string;
  barrio: string;
  reference: string;
  postal_code: string;
  country: string;
  ci: string;
  phone: string;
  recipient_name: string;
}

const MONTEVIDEO_BARRIOS = URUGUAY_LOCATIONS['Montevideo'] || [];

/**
 * Normalizes a saved or legacy Uruguay address without inventing missing fields.
 * Handles historical records where CustomerPortal stored Montevideo barrios inside `city`.
 */
export function normalizeUruguayAddress(
  raw: SavedAddressRecord | null | undefined
): NormalizedAddress {
  const addr = raw || {};
  const department = (addr.department || '').trim();
  const rawCity = (addr.city || '').trim();
  const rawBarrio = (addr.barrio || '').trim();
  const isMontevideo = department.toLowerCase() === 'montevideo';

  let city = rawCity;
  let barrio = rawBarrio;

  if (isMontevideo) {
    city = 'Montevideo';
    if (!barrio && rawCity && rawCity.toLowerCase() !== 'montevideo') {
      const matched = matchLocationName(rawCity, MONTEVIDEO_BARRIOS);
      barrio = matched || rawCity;
    } else if (barrio) {
      const matched = matchLocationName(barrio, MONTEVIDEO_BARRIOS);
      if (matched) {
        barrio = matched;
      }
    }
  } else if (department && rawCity) {
    const deptLocations = URUGUAY_LOCATIONS[department];
    if (deptLocations && deptLocations.length > 0) {
      const matched = matchLocationName(rawCity, deptLocations);
      if (matched) {
        city = matched;
      }
    }
  }

  return {
    label: (addr.label || '').trim(),
    street: (addr.street || '').trim(),
    apartment: (addr.apartment || '').trim(),
    city,
    department: isMontevideo ? 'Montevideo' : department,
    barrio,
    reference: (addr.reference || '').trim(),
    postal_code: (addr.postal_code || '').trim(),
    country: (addr.country || 'Uruguay').trim() || 'Uruguay',
    ci: (addr.ci || '').trim(),
    phone: (addr.phone || '').trim(),
    recipient_name: (addr.recipient_name || '').trim(),
  };
}

/**
 * Checks whether a normalized address has all required fields for Uruguay home delivery.
 */
export function isUruguayHomeAddressComplete(addr: {
  street?: string;
  department?: string;
  city?: string;
  barrio?: string;
}): boolean {
  const street = (addr.street || '').trim();
  const department = (addr.department || '').trim();
  if (!street || !department) return false;
  if (department === 'Montevideo') {
    return !!(addr.barrio || '').trim();
  }
  return !!(addr.city || '').trim();
}

/**
 * Moves the address at `index` to position 0 (primary) without losing or duplicating entries.
 */
export function promotePrimaryAddress<T>(addresses: T[], index: number): T[] {
  if (!Array.isArray(addresses) || index <= 0 || index >= addresses.length) {
    return addresses;
  }
  return [addresses[index], ...addresses.filter((_, i) => i !== index)];
}

/**
 * Removes the address at `index` cleanly.
 */
export function removeAddressAtIndex<T>(addresses: T[], index: number): T[] {
  if (!Array.isArray(addresses) || index < 0 || index >= addresses.length) {
    return addresses;
  }
  return addresses.filter((_, i) => i !== index);
}
