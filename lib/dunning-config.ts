import { supabase } from './supabase';

export interface FollowupSchedule {
  advance_days: number;
  followup_1_days: number;
  followup_2_days: number;
  followup_3_days: number;
  holidays: string[]; // YYYY-MM-DD
}

const DEFAULTS: FollowupSchedule = {
  advance_days: 7,
  followup_1_days: 2,
  followup_2_days: 3,
  followup_3_days: 3,
  holidays: [],
};

const CONFIG_KEY = 'followup_schedule';

export async function getFollowupSchedule(): Promise<FollowupSchedule> {
  const { data } = await supabase
    .from('dunning_settings')
    .select('value')
    .eq('key', CONFIG_KEY)
    .single();

  if (!data) return { ...DEFAULTS };

  try {
    const parsed = JSON.parse((data as { value: string }).value);
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function updateFollowupSchedule(patch: Partial<FollowupSchedule>): Promise<void> {
  const current = await getFollowupSchedule();
  const updated = { ...current, ...patch };
  await supabase
    .from('dunning_settings')
    .upsert({ key: CONFIG_KEY, value: JSON.stringify(updated), updated_at: new Date().toISOString() });
}

// Returns true if today (Dubai time, UTC+4) is a Sunday or in the holidays list.
export function isTodayHoliday(schedule: FollowupSchedule): boolean {
  const dubaiNow = new Date(Date.now() + 4 * 60 * 60 * 1000);
  if (dubaiNow.getUTCDay() === 0) return true; // Sunday
  const todayISO = dubaiNow.toISOString().slice(0, 10);
  return schedule.holidays.includes(todayISO);
}
