import type { FileHandle } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import { CsvWriter } from './csv-writer.js';
import { LOGGER } from './logger.js';
import { WaterHeaterStore } from './water-heater-store.js';
import { WaterHeater } from './waterheater.js';

type Snapshot = ReturnType<WaterHeater['toStorage']>;

const stringFields = [
    'moduleAPI', 'moduleFirmwareVersion', 'masterFirmwareVersion', 'masterModelId',
    'displayFirmwareVersion', 'wifiFirmwareVersion', 'mode', 'units', 'leakDetected',
    'grid', 'airFilterStatus', 'condensePumpFail', 'systemInHeating', 'hotWaterVolume',
    'leak', 'dryFire', 'elementFail', 'tankSensorFail', 'ecoError', 'masterDisplayFail',
    'systemSensorFail', 'compSensorFail', 'systemFail', 'faultCodes', 'unConnectNumber',
    'addressData', 'signalStrength',
] as const;
const numberFields = ['updateRate', 'setPoint', 'maxSetPoint', 'upperTemperature', 'lowerTemperature'] as const;

function decodeSnapshot(header: string[], row: string[], deviceId: string): Snapshot {
    if (row.length !== header.length) throw new Error('Incorrect column count');
    const values = new Map(header.map((name, index) => [name, row[index]]));
    if (values.get('deviceId') !== deviceId) throw new Error('Device ID does not match directory');
    const timestamp = values.get('timestamp');
    if (!timestamp || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp)) {
        throw new Error('Invalid timestamp');
    }
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== timestamp) throw new Error('Invalid timestamp');

    const state = new WaterHeater(deviceId).toStorage();
    state.lastUpdated = date;
    for (const key of stringFields) {
        const value = values.get(key);
        if (value) state[key] = value;
    }
    for (const key of numberFields) {
        const value = values.get(key);
        if (value) {
            const number = Number(value);
            if (!Number.isFinite(number)) throw new Error(`Invalid numeric field ${key}`);
            state[key] = number;
        }
    }
    const modes = values.get('availableModes');
    if (modes) {
        const parsed: unknown = JSON.parse(modes);
        if (!Array.isArray(parsed) || !parsed.every(value => typeof value === 'string')) {
            throw new Error('Invalid availableModes');
        }
        state.availableModes = parsed;
    }
    return state;
}

async function lastSnapshot(file: FileHandle, deviceId: string, filename: string): Promise<Snapshot> {
    const size = (await file.stat()).size;
    const tail = Buffer.alloc(1);
    if (size > 0) await file.read(tail, 0, 1, size - 1);
    const hasFinalNewline = size > 0 && tail[0] === 10;
    const parser = parse({
        relax_column_count: true,
        skip_records_with_error: true,
        on_skip: error => {
            LOGGER.warn({ message: 'Skipping malformed CSV record', deviceId, filename, err: error });
        },
        on_record: (record, info) => {
            if (!hasFinalNewline && info.bytes === size) {
                LOGGER.warn({ message: 'Skipping incomplete final CSV record', deviceId, filename });
                return null;
            }
            return record;
        },
    });
    let header: string[] | undefined;
    let latest: Snapshot | undefined;
    await pipeline(file.createReadStream({ start: 0, autoClose: false }), parser, new Writable({
        objectMode: true,
        write(record: unknown, _encoding, done) {
            if (!Array.isArray(record) || !record.every(value => typeof value === 'string')) {
                done(new Error('Invalid CSV record'));
                return;
            }
            if (!header) {
                if (!record.includes('timestamp') || !record.includes('deviceId') ||
                    new Set(record).size !== record.length) {
                    done(new Error('Invalid CSV header'));
                    return;
                }
                header = record;
            } else {
                try {
                    latest = decodeSnapshot(header, record, deviceId);
                } catch (error) {
                    LOGGER.warn({ message: 'Skipping invalid CSV snapshot', deviceId, filename, err: error });
                }
            }
            done();
        },
    }));
    if (!header) throw new Error('Invalid CSV header');
    if (!latest) throw new Error('No valid CSV snapshots');
    return latest;
}

export async function restoreWaterHeaters(store: WaterHeaterStore, csvWriter: CsvWriter): Promise<void> {
    let deviceIds: string[];
    try {
        deviceIds = await csvWriter.listDeviceIds();
    } catch (error) {
        LOGGER.error({ message: 'Failed to list water heater logs', err: error });
        throw error;
    }
    for (const deviceId of deviceIds) {
        try {
            const [filename] = await csvWriter.listWaterHeaterLogs(deviceId);
            if (!filename) continue;
            const file = await csvWriter.openWaterHeaterLog(deviceId, filename);
            if (!file) throw new Error('Latest CSV log is unavailable');
            try {
                const snapshot = await lastSnapshot(file, deviceId, filename);
                store.restoreWaterHeater(WaterHeater.fromStorage(snapshot));
            } finally {
                await file.close();
            }
        } catch (error) {
            LOGGER.error({ message: 'Failed to restore water heater from CSV', deviceId, err: error });
        }
    }
}
