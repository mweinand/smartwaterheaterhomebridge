import express from 'express';
import { CsvWriter } from '../csv-writer.js';
import { validateDeviceId } from '../device-id.js';
import { LOGGER } from '../logger.js';
import { WaterHeaterStore } from '../water-heater-store.js';
import type { WaterHeaterDesiredState } from '../waterheater.js';

const WaterHeatersRouter = (waterHeaterStore: WaterHeaterStore, csvWriter: CsvWriter) => {
    const router = express.Router();

    router.get('/', async (req, res) => {
        try {
            const waterHeaters = await waterHeaterStore.getAllWaterHeaters();
            const waterHeatersResponse = waterHeaters.map(wh => {
                return {
                    deviceId: wh.deviceId,
                    status: wh.state.mode,
                    setPoint: wh.state.setPoint,
                    lastUpdated: wh.state.lastUpdated
                }
            });
            res.status(200).json(waterHeatersResponse);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            res.status(500).json({ success: false, error: errorMessage });
        }
    });

    router.get('/:deviceId/logs{/:filename}', async (req, res) => {
        const { deviceId, filename } = req.params;
        try {
            validateDeviceId(deviceId);
        } catch {
            res.status(400).json({ success: false, error: 'Invalid device ID' });
            return;
        }
        try {
            if (!await waterHeaterStore.getWaterHeater(deviceId)) {
                res.status(404).json({ success: false, error: 'Water heater not found' });
                return;
            }
            if (filename === undefined) {
                const files = await csvWriter.listWaterHeaterLogs(deviceId);
                res.status(200).json({ success: true, data: files });
                return;
            }
            const file = await csvWriter.openWaterHeaterLog(deviceId, filename);
            if (!file) {
                res.status(404).json({ success: false, error: 'CSV log not found' });
                return;
            }
            if (res.destroyed) {
                await file.close();
                return;
            }
            const stream = file.createReadStream();
            res.attachment(filename);
            stream.on('error', error => {
                LOGGER.error({ message: 'Failed to stream CSV log', err: error });
                if (res.headersSent) res.destroy(error);
                else {
                    res.removeHeader('Content-Disposition');
                    res.status(500).json({ success: false, error: 'Failed to read CSV log' });
                }
            });
            res.on('close', () => stream.destroy());
            stream.pipe(res);
        } catch (error) {
            LOGGER.error({ message: 'Failed to access CSV logs', err: error });
            res.status(500).json({ success: false, error: 'Failed to access CSV logs' });
        }
    });

    router.get('/:deviceId', async (req, res) => {
        try {
            const waterHeater = await waterHeaterStore.getWaterHeater(req.params.deviceId);
            if (!waterHeater) {
                res.status(404).json({ success: false, error: 'Water heater not found' });
                return;
            }
            res.status(200).json({
                success: true,
                data: waterHeater.toStorage(),
                desiredState: waterHeater.desiredState,
                limits: waterHeater.getDesiredStateLimits(),
            });
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            res.status(500).json({ success: false, error: errorMessage });
        }
    });

    router.patch('/:deviceId', async (req, res) => {
        try {
            validateDeviceId(req.params.deviceId);
        } catch {
            res.status(400).json({ success: false, error: 'Invalid device ID' });
            return;
        }

        let waterHeater;
        try {
            waterHeater = await waterHeaterStore.getWaterHeater(req.params.deviceId);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            res.status(500).json({ success: false, error: errorMessage });
            return;
        }
        if (!waterHeater) {
            res.status(404).json({ success: false, error: 'Water heater not found' });
            return;
        }

        const body: unknown = req.body;
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
            res.status(400).json({ success: false, error: 'Desired state must be a JSON object' });
            return;
        }
        const desiredState: WaterHeaterDesiredState = {};
        for (const [key, value] of Object.entries(body)) {
            if (key === 'mode' && typeof value === 'string') {
                desiredState.mode = value;
            } else if (key === 'setPoint' && typeof value === 'number' && Number.isFinite(value)) {
                desiredState.setPoint = value;
            } else if (key === 'updateRate' && typeof value === 'number' && Number.isFinite(value)) {
                desiredState.updateRate = value;
            } else {
                res.status(400).json({ success: false, error: `Invalid desired state field: ${key}` });
                return;
            }
        }

        try {
            waterHeater.setDesiredState(desiredState);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            res.status(400).json({ success: false, error: errorMessage });
            return;
        }
        res.status(200).json({ success: true, data: waterHeater.desiredState });
    });

    return router;
};

export { WaterHeatersRouter };