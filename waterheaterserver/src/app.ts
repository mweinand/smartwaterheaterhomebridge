import express from 'express';
import bodyParser from 'body-parser';
import type { Server } from 'node:http';
import { CsvWriter } from './csv-writer.js';
import { LOGGER } from './logger.js';
import { restoreWaterHeaters } from './restore-water-heaters.js';
import { AdminRouter } from './routes/admin.js';
import { IngestRouter } from './routes/ingest.js';
import { WaterHeatersRouter } from './routes/water-heaters.js';
import { WaterHeaterStore } from './water-heater-store.js';
import { ScheduleService } from './schedule-service.js';
import { WaterHeaterUpdates } from './water-heater-updates.js';

export async function startServer(store: WaterHeaterStore, csvWriter: CsvWriter, port = 8001): Promise<Server> {
    await restoreWaterHeaters(store, csvWriter);
    const schedules = await ScheduleService.create(
        process.env.SCHEDULE_CONFIG ?? 'schedule-config/schedules.json',
        process.env.SCHEDULE_STATE_DIRECTORY ?? 'schedule-state',
    );
    for (const heater of store.getAllWaterHeaters()) schedules.reconcile(heater);

    const updates = new WaterHeaterUpdates();
    const app = express();
    app.disable('x-powered-by');
    app.use(bodyParser.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(async (req, res, next) => {
        LOGGER.debug({ message: 'Got Request', body: req.body, path: req.path, method: req.method });
        return next();
    });
    app.use('/~branecky', IngestRouter(store, csvWriter, schedules, updates));
    app.use('/water-heaters', WaterHeatersRouter(store, csvWriter, schedules));
    app.use('/admin', AdminRouter());

    return new Promise((resolve, reject) => {
        const server = app.listen(port, () => {
            server.off('error', reject);
            updates.attach(server);
            resolve(server);
        });
        server.once('error', reject);
    });
}
