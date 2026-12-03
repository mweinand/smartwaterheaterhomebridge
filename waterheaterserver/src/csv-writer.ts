import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { validateDeviceId } from './device-id.js';
import type { WaterHeaterState } from './waterheater.js';

const stateFields = [
    'deviceId', 'moduleAPI', 'moduleFirmwareVersion', 'masterFirmwareVersion', 'masterModelId',
    'displayFirmwareVersion', 'wifiFirmwareVersion', 'updateRate', 'mode', 'setPoint', 'units',
    'leakDetected', 'maxSetPoint', 'grid', 'airFilterStatus', 'condensePumpFail', 'availableModes',
    'systemInHeating', 'hotWaterVolume', 'leak', 'dryFire', 'elementFail', 'tankSensorFail',
    'ecoError', 'masterDisplayFail', 'systemSensorFail', 'compSensorFail', 'systemFail',
    'upperTemperature', 'lowerTemperature', 'faultCodes', 'unConnectNumber', 'addressData',
    'signalStrength', 'lastUpdated',
] as const satisfies readonly (keyof WaterHeaterState)[];

export function isDailyCsvFilename(deviceId: string, filename: string): boolean {
    const prefix = `${deviceId}-`;
    return filename.startsWith(prefix) && /^\d{8}\.csv$/.test(filename.slice(prefix.length));
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export class CsvWriteError extends Error {
    constructor(cause: unknown) {
        super('Failed to write or retain CSV logs', { cause });
        this.name = 'CsvWriteError';
    }
}

export class CsvWriter {
    private readonly locks = new Map<string, Promise<void>>();
    private readonly retentionLimit: number;

    constructor(
        private readonly logsDirectory = 'logs',
        retentionLimit = process.env.CSV_LOG_RETENTION ?? '90',
    ) {
        if (!/^[1-9]\d*$/.test(retentionLimit) || !Number.isSafeInteger(Number(retentionLimit))) {
            throw new Error('CSV_LOG_RETENTION must be a positive integer');
        }
        this.retentionLimit = Number(retentionLimit);
    }

    async withDeviceLock<T>(deviceId: unknown, operation: () => Promise<T>): Promise<T> {
        validateDeviceId(deviceId);
        const previous = this.locks.get(deviceId) ?? Promise.resolve();
        let release!: () => void;
        const finished = new Promise<void>(resolve => { release = resolve; });
        const current = previous.then(() => finished);
        this.locks.set(deviceId, current);
        await previous;
        try {
            return await operation();
        } finally {
            release();
            if (this.locks.get(deviceId) === current) this.locks.delete(deviceId);
        }
    }

    private async checkedDeviceDirectory(deviceId: string): Promise<string> {
        validateDeviceId(deviceId);
        const directory = join(this.logsDirectory, deviceId);
        const info = await lstat(directory);
        if (!info.isDirectory()) throw new Error('CSV log directory is not a directory');
        return directory;
    }

    async listDeviceIds(): Promise<string[]> {
        try {
            const entries = await readdir(this.logsDirectory, { withFileTypes: true });
            return entries.filter(entry => {
                if (!entry.isDirectory()) return false;
                try {
                    validateDeviceId(entry.name);
                    return true;
                } catch {
                    return false;
                }
            }).map(entry => entry.name);
        } catch (error) {
            if (isMissing(error)) return [];
            throw error;
        }
    }

    async listWaterHeaterLogs(deviceId: string): Promise<string[]> {
        return this.withDeviceLock(deviceId, async () => {
            try {
                const directory = await this.checkedDeviceDirectory(deviceId);
                return (await readdir(directory, { withFileTypes: true }))
                    .filter(entry => entry.isFile() && isDailyCsvFilename(deviceId, entry.name))
                    .map(entry => entry.name)
                    .sort()
                    .reverse();
            } catch (error) {
                if (isMissing(error)) return [];
                throw error;
            }
        });
    }

    async openWaterHeaterLog(deviceId: string, filename: string) {
        validateDeviceId(deviceId);
        if (!isDailyCsvFilename(deviceId, filename)) return null;
        return this.withDeviceLock(deviceId, async () => {
            try {
                const directory = await this.checkedDeviceDirectory(deviceId);
                const file = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    if ((await file.stat()).isFile()) return file;
                } catch (error) {
                    await file.close();
                    throw error;
                }
                await file.close();
                return null;
            } catch (error) {
                if (isMissing(error) || (error instanceof Error && 'code' in error && error.code === 'ELOOP')) return null;
                throw error;
            }
        });
    }

    async writeWaterHeaterState(state: WaterHeaterState): Promise<void> {
        validateDeviceId(state.deviceId);
        const date = state.lastUpdated.toISOString().slice(0, 10).replaceAll('-', '');
        const directory = join(this.logsDirectory, state.deviceId);
        const filename = `${state.deviceId}-${date}.csv`;
        const csvValue = (value: string | Date |number | string[] | undefined): string => {
            const text = Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');
            return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
        };
        const header = ['timestamp', ...stateFields].map(csvValue).join(',');
        const row = [
            state.lastUpdated.toISOString(),
            ...stateFields.map(field => state[field]),
        ].map(csvValue).join(',');

        try {
            await mkdir(directory, { recursive: true });
            const file = await open(join(directory, filename), 'a+');
            try {
                const isEmpty = (await file.stat()).size === 0;
                await file.appendFile(`${isEmpty ? `${header}\n` : ''}${row}\n`);
            } finally {
                await file.close();
            }

            const files = (await readdir(directory, { withFileTypes: true }))
                .filter(entry => entry.isFile() && isDailyCsvFilename(state.deviceId, entry.name))
                .map(entry => entry.name)
                .sort()
                .reverse();
            for (const oldFile of files.slice(this.retentionLimit)) {
                await unlink(join(directory, oldFile));
            }
        } catch (error) {
            throw new CsvWriteError(error);
        }
    }
}
