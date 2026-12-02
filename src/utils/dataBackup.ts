import type { CatchLogItem, FishingSpot, TackleItem } from '../types/catchLogTypes';
import { loadProfile, PROFILE_STORAGE_KEY, type AnglerProfile } from './profile';
import {
  FISHING_DATA_STORAGE_KEYS,
  loadStoredCatches,
  loadStoredSpots,
  loadStoredTackle,
} from './storage';

export const FISHING_BACKUP_VERSION = 1;
export const MAX_FISHING_BACKUP_BYTES = 15 * 1024 * 1024;

export type FishingBackupData = {
  catches: CatchLogItem[];
  spots: FishingSpot[];
  tackle: TackleItem[];
  profile: AnglerProfile;
};

export type FishingDataBackup = {
  app: 'FishAI';
  schemaVersion: 1;
  exportedAt: string;
  data: FishingBackupData;
};

export type FishingBackupValidation =
  | { ok: true; backup: FishingDataBackup }
  | { ok: false; error: string };

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isCoordinate = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

function validCatch(value: unknown): value is CatchLogItem {
  return isRecord(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.timestamp) &&
    isNonEmptyString(value.species) &&
    isNonEmptyString(value.commonName) &&
    typeof value.notes === 'string';
}

function validSpot(value: unknown): value is FishingSpot {
  return isRecord(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.waterBody) &&
    isCoordinate(value.latitude, -90, 90) &&
    isCoordinate(value.longitude, -180, 180);
}

function validTackle(value: unknown): value is TackleItem {
  return isRecord(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.category) &&
    typeof value.quantity === 'number' && Number.isFinite(value.quantity) && value.quantity >= 0;
}

function validProfile(value: unknown): value is AnglerProfile {
  if (!isRecord(value) || !isNonEmptyString(value.species) || !Array.isArray(value.tackle) ||
      !value.tackle.every((item) => typeof item === 'string')) return false;
  if (value.location === null) return true;
  return isRecord(value.location) &&
    isNonEmptyString(value.location.label) &&
    isCoordinate(value.location.latitude, -90, 90) &&
    isCoordinate(value.location.longitude, -180, 180);
}

export function createFishingDataBackup(data: FishingBackupData, exportedAt = new Date().toISOString()): FishingDataBackup {
  return {
    app: 'FishAI',
    schemaVersion: FISHING_BACKUP_VERSION,
    exportedAt,
    data,
  };
}

export function validateFishingDataBackup(value: unknown): FishingBackupValidation {
  if (!isRecord(value) || value.app !== 'FishAI') {
    return { ok: false, error: 'This file is not a FishAI fishing-data backup.' };
  }
  if (value.schemaVersion !== FISHING_BACKUP_VERSION) {
    return { ok: false, error: 'This backup version is not supported by this FishAI version.' };
  }
  if (!isNonEmptyString(value.exportedAt) || !isRecord(value.data)) {
    return { ok: false, error: 'The backup is missing required information.' };
  }
  const { catches, spots, tackle, profile } = value.data;
  if (!Array.isArray(catches) || !catches.every(validCatch) ||
      !Array.isArray(spots) || !spots.every(validSpot) ||
      !Array.isArray(tackle) || !tackle.every(validTackle) ||
      !validProfile(profile)) {
    return { ok: false, error: 'The backup contains invalid or incomplete fishing records. No data was changed.' };
  }
  return { ok: true, backup: value as unknown as FishingDataBackup };
}

export function createLocalFishingDataBackup(exportedAt?: string): FishingDataBackup {
  return createFishingDataBackup({
    catches: loadStoredCatches(),
    spots: loadStoredSpots(),
    tackle: loadStoredTackle(),
    profile: loadProfile(),
  }, exportedAt);
}

/** Replace only FishAI's fishing data. If any write fails, restore every old value. */
export function restoreFishingDataBackup(backup: FishingDataBackup, storage: StorageLike = window.localStorage): void {
  const entries: Array<[string, unknown]> = [
    [FISHING_DATA_STORAGE_KEYS.catches, backup.data.catches],
    [FISHING_DATA_STORAGE_KEYS.spots, backup.data.spots],
    [FISHING_DATA_STORAGE_KEYS.tackle, backup.data.tackle],
    [PROFILE_STORAGE_KEY, backup.data.profile],
  ];
  const before = entries.map(([key]) => [key, storage.getItem(key)] as const);

  try {
    for (const [key, value] of entries) storage.setItem(key, JSON.stringify(value));
  } catch {
    for (const [key, value] of before) {
      try {
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, value);
      } catch {
        // Best-effort rollback if the browser storage implementation itself fails.
      }
    }
    throw new Error('FishAI could not save the backup. Check available device storage and try again.');
  }
}
