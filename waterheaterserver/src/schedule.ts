import { Temporal } from '@js-temporal/polyfill';
import { readFile } from 'node:fs/promises';
import { validateDeviceId } from './device-id.js';

export type ScheduleEntry = { days: number[]; time: string; mode: string; setPoint: number };
export type Schedule = { timeZone: string; units: 'F'; entries: ScheduleEntry[] };
export type Transition = { at: string; mode: string; setPoint: number };

function object(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keys(value: Record<string, unknown>, allowed: string[]): boolean {
    return Object.keys(value).every(key => allowed.includes(key));
}

export function parseSchedules(value: unknown): Map<string, Schedule> {
    if (!object(value) || !keys(value, ['version', 'devices']) || value.version !== 1 || !object(value.devices)) {
        throw new Error('Invalid schedule configuration');
    }
    const schedules = new Map<string, Schedule>();
    for (const [deviceId, device] of Object.entries(value.devices)) {
        validateDeviceId(deviceId);
        if (!object(device) || !keys(device, ['timeZone', 'units', 'entries'])
            || typeof device.timeZone !== 'string' || /^[+-]/.test(device.timeZone) || device.units !== 'F'
            || !Array.isArray(device.entries) || device.entries.length === 0) {
            throw new Error(`Invalid schedule for ${deviceId}`);
        }
        try {
            Temporal.Now.instant().toZonedDateTimeISO(device.timeZone);
        } catch {
            throw new Error(`Invalid time zone for ${deviceId}`);
        }
        const occupied = new Set<string>();
        const entries: ScheduleEntry[] = device.entries.map((entry: unknown) => {
            if (!object(entry) || !keys(entry, ['days', 'time', 'mode', 'setPoint'])
                || !Array.isArray(entry.days) || entry.days.length === 0
                || !entry.days.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
                || typeof entry.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time)
                || typeof entry.mode !== 'string' || !entry.mode.trim()
                || typeof entry.setPoint !== 'number' || !Number.isSafeInteger(entry.setPoint)
                || entry.setPoint < 60) {
                throw new Error(`Invalid schedule entry for ${deviceId}`);
            }
            for (const day of entry.days) {
                const key = `${day}:${entry.time}`;
                if (occupied.has(key)) throw new Error(`Duplicate schedule entry for ${deviceId}: ${key}`);
                occupied.add(key);
            }
            return { days: entry.days as number[], time: entry.time, mode: entry.mode, setPoint: entry.setPoint };
        });
        schedules.set(deviceId, { timeZone: device.timeZone, units: 'F', entries });
    }
    return schedules;
}

export async function loadSchedules(path: string): Promise<Map<string, Schedule>> {
    return parseSchedules(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

export function transitions(schedule: Schedule, now: Date): { current: Transition; upcoming: Transition[] } {
    const instant = Temporal.Instant.fromEpochMilliseconds(now.getTime());
    const localDate = instant.toZonedDateTimeISO(schedule.timeZone).toPlainDate();
    const results: Transition[] = [];
    for (let offset = -15; offset <= 36; offset++) {
        const date = localDate.add({ days: offset });
        for (const entry of schedule.entries) {
            if (!entry.days.includes(date.dayOfWeek)) continue;
            const local = date.toPlainDateTime(Temporal.PlainTime.from(entry.time));
            const zoned = local.toZonedDateTime(schedule.timeZone, { disambiguation: 'earlier' });
            if (!zoned.toPlainDateTime().equals(local)) continue;
            results.push({ at: zoned.toInstant().toString(), mode: entry.mode, setPoint: entry.setPoint });
        }
    }
    results.sort((a, b) => Temporal.Instant.compare(a.at, b.at));
    const before = results.filter(result => Temporal.Instant.compare(result.at, instant) <= 0);
    const after = results.filter(result => Temporal.Instant.compare(result.at, instant) > 0);
    const current = before.at(-1);
    if (!current || after.length < 3) throw new Error('Unable to calculate schedule transitions');
    return { current, upcoming: after.slice(0, 3) };
}
