import type { ScheduleStatus } from './schedule-service.js';
import type { WaterHeater, WaterHeaterDesiredState, WaterHeaterState } from './waterheater.js';

export type WaterHeaterSummary = {
    deviceId: string;
    status?: string;
    setPoint?: number;
    lastUpdated: Date;
};

export type WaterHeaterDetailsResponse = {
    success: true;
    data: WaterHeaterState;
    desiredState: WaterHeaterDesiredState;
    limits: ReturnType<WaterHeater['getDesiredStateLimits']>;
    schedule?: ScheduleStatus;
};

export function waterHeaterSummary(waterHeater: WaterHeater): WaterHeaterSummary {
    const summary: WaterHeaterSummary = {
        deviceId: waterHeater.deviceId,
        lastUpdated: new Date(waterHeater.state.lastUpdated),
    };
    if (waterHeater.state.mode !== undefined) summary.status = waterHeater.state.mode;
    if (waterHeater.state.setPoint !== undefined) summary.setPoint = waterHeater.state.setPoint;
    return summary;
}

export function waterHeaterDetails(
    waterHeater: WaterHeater,
    schedule?: ScheduleStatus,
): WaterHeaterDetailsResponse {
    return {
        success: true,
        data: waterHeater.toStorage(),
        desiredState: { ...waterHeater.desiredState },
        limits: waterHeater.getDesiredStateLimits(),
        ...(schedule ? { schedule } : {}),
    };
}
