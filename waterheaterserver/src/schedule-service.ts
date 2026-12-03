import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOGGER } from './logger.js';
import { loadSchedules, transitions, type Schedule, type Transition } from './schedule.js';
import type { WaterHeater, WaterHeaterDesiredState } from './waterheater.js';

type Override = { requestedAt: string; mode?: string; setPoint?: number };
export type ScheduleStatus = {
    timeZone: string;
    units: 'F';
    override: boolean;
    error: string | null;
    upcoming: Transition[];
};

function missing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export class ScheduleService {
    private readonly overrides = new Map<string, Override>();
    private readonly errors = new Map<string, string>();

    private constructor(
        private readonly schedules: Map<string, Schedule>,
        private readonly directory: string,
        private readonly clock: () => Date,
    ) {}

    static async create(configPath: string, directory: string, clock: () => Date = () => new Date()): Promise<ScheduleService> {
        const service = new ScheduleService(await loadSchedules(configPath), directory, clock);
        await mkdir(directory, { recursive: true });
        for (const id of service.schedules.keys()) {
            let value: unknown;
            try {
                value = JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')) as unknown;
            } catch (error) {
                if (missing(error)) continue;
                throw error;
            }
            if (typeof value !== 'object' || value === null || Array.isArray(value)
                || !('requestedAt' in value) || typeof value.requestedAt !== 'string'
                || !Number.isFinite(Date.parse(value.requestedAt))
                || ('mode' in value && typeof value.mode !== 'string')
                || ('setPoint' in value && (typeof value.setPoint !== 'number' || !Number.isFinite(value.setPoint)))
                || (!('mode' in value) && !('setPoint' in value))) {
                throw new Error(`Invalid stored schedule override for ${id}`);
            }
            const record: Override = { requestedAt: value.requestedAt };
            if ('mode' in value && typeof value.mode === 'string') record.mode = value.mode;
            if ('setPoint' in value && typeof value.setPoint === 'number') record.setPoint = value.setPoint;
            service.overrides.set(id, record);
        }
        return service;
    }

    private report(id: string, error: string | null): void {
        if (error === null) {
            this.errors.delete(id);
        } else if (this.errors.get(id) !== error) {
            this.errors.set(id, error);
            LOGGER.error({ message: 'Cannot apply water heater schedule', deviceId: id, error });
        }
    }

    reconcile(heater: WaterHeater): ScheduleStatus | undefined {
        const schedule = this.schedules.get(heater.deviceId);
        if (!schedule) return undefined;
        const now = this.clock();
        const { current, upcoming } = transitions(schedule, now);
        const saved = this.overrides.get(heater.deviceId);
        const active = saved !== undefined && Date.parse(current.at) <= Date.parse(saved.requestedAt);
        let error: string | null = null;
        try {
            if (heater.state.units !== schedule.units) throw new Error(`Expected reported units ${schedule.units}`);
            if (heater.state.maxSetPoint === undefined) throw new Error('The heater has not reported its maximum set point');
            heater.validateDesiredState({ mode: current.mode, setPoint: current.setPoint });
            heater.desiredState.mode = current.mode;
            heater.desiredState.setPoint = current.setPoint;
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Invalid scheduled state';
            delete heater.desiredState.mode;
            delete heater.desiredState.setPoint;
        }
        if (active && saved) {
            const manual: WaterHeaterDesiredState = {};
            if (saved.mode !== undefined) manual.mode = saved.mode;
            if (saved.setPoint !== undefined) manual.setPoint = saved.setPoint;
            try {
                heater.setDesiredState(manual);
            } catch (reason) {
                if (manual.mode !== undefined) delete heater.desiredState.mode;
                if (manual.setPoint !== undefined) delete heater.desiredState.setPoint;
                error = reason instanceof Error ? reason.message : 'Invalid manual override';
            }
        }
        this.report(heater.deviceId, error);
        return { timeZone: schedule.timeZone, units: schedule.units, override: active, error, upcoming };
    }

    async setManual(heater: WaterHeater, desired: WaterHeaterDesiredState): Promise<void> {
        heater.validateDesiredState(desired);
        const schedule = this.schedules.get(heater.deviceId);
        if (!schedule || (desired.mode === undefined && desired.setPoint === undefined)) {
            heater.setDesiredState(desired);
            return;
        }
        const now = this.clock();
        const { current } = transitions(schedule, now);
        const previous = this.overrides.get(heater.deviceId);
        const active = previous && Date.parse(current.at) <= Date.parse(previous.requestedAt);
        const record: Override = { ...(active ? previous : {}), requestedAt: now.toISOString() };
        if (desired.mode !== undefined) record.mode = desired.mode;
        if (desired.setPoint !== undefined) record.setPoint = desired.setPoint;
        const path = join(this.directory, `${heater.deviceId}.json`);
        const temp = `${path}.${randomUUID()}.tmp`;
        try {
            await writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
            await rename(temp, path);
        } catch (error) {
            try { await unlink(temp); } catch (cleanupError) {
                if (!missing(cleanupError)) LOGGER.error({ message: 'Failed to remove temporary override file', err: cleanupError });
            }
            throw error;
        }
        this.overrides.set(heater.deviceId, record);
        heater.setDesiredState(desired);
    }
}
