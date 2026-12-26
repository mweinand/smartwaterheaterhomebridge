import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { LOGGER } from './logger.js';
import {
    waterHeaterDetails,
    waterHeaterSummary,
    type WaterHeaterDetailsResponse,
    type WaterHeaterSummary,
} from './water-heater-responses.js';
import type { ScheduleStatus } from './schedule-service.js';
import type { WaterHeater } from './waterheater.js';

export type WaterHeaterUpdate = {
    type: 'water-heater-updated';
    summary: WaterHeaterSummary;
    details: WaterHeaterDetailsResponse;
};

export class WaterHeaterUpdates {
    private server: WebSocketServer | undefined;

    attach(server: Server): void {
        if (this.server) throw new Error('Water heater updates are already attached to a server');
        this.server = new WebSocketServer({ server, path: '/updates' });
        this.server.on('error', error => {
            LOGGER.error({ message: 'WebSocket server error', err: error });
        });
        server.once('close', () => {
            for (const client of this.server?.clients ?? []) client.terminate();
            this.server = undefined;
        });
    }

    publish(waterHeater: WaterHeater, schedule?: ScheduleStatus): void {
        const update: WaterHeaterUpdate = {
            type: 'water-heater-updated',
            summary: waterHeaterSummary(waterHeater),
            details: waterHeaterDetails(waterHeater, schedule),
        };
        const message = JSON.stringify(update);
        for (const client of this.server?.clients ?? []) {
            if (client.readyState !== WebSocket.OPEN) continue;
            client.send(message, error => {
                if (error) LOGGER.error({ message: 'Failed to send water heater update', err: error });
            });
        }
    }
}
