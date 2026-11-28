import { LOGGER } from './src/logger.js';
import { WaterHeaterStore } from './src/water-heater-store.js';
import { CsvWriter } from './src/csv-writer.js';
import { startServer } from './src/app.js';

LOGGER.debug({message: 'Loaded Server'});

const waterHeaterStore: WaterHeaterStore = new WaterHeaterStore();
const csvWriter = new CsvWriter();

await startServer(waterHeaterStore, csvWriter);
LOGGER.info({message: "Server listening on 8001"});