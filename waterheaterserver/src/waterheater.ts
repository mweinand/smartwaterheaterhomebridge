import { LOGGER } from "./logger.js";
import { MAPPING, MODE_MAPPING } from './mappings.js';

export const COMMAND_MAPPING = {
    mode: 'Mode',
    updateRate: 'UpdateRate',
    temperature: 'SetPoint',
}

export type WaterHeaterState = {
    deviceId: string;
    moduleAPI?: string | undefined;
    moduleFirmwareVersion?: string | undefined; 
    masterFirmwareVersion?: string | undefined; 
    masterModelId?:  string | undefined;
    displayFirmwareVersion?:  string | undefined;
    wifiFirmwareVersion?:  string | undefined;
    updateRate?: number | undefined;
    mode?: string | undefined;
    setPoint?: number | undefined;
    units?: string | undefined;
    leakDetected?: string | undefined;
    maxSetPoint?: number | undefined;
    grid?: string | undefined;
    airFilterStatus?: string | undefined;
    condensePumpFail?: string | undefined;
    availableModes?: string[];
    systemInHeating?: string | undefined;
    hotWaterVolume?: string | undefined;
    leak?: string | undefined;
    dryFire?: string | undefined;
    elementFail?: string | undefined;
    tankSensorFail?: string | undefined;
    ecoError?: string | undefined;
    masterDisplayFail?: string | undefined;
    systemSensorFail?: string | undefined;
    compSensorFail?: string | undefined;
    systemFail?: string | undefined;
    upperTemperature?: number | undefined;
    lowerTemperature?: number | undefined;
    faultCodes?: string | undefined;
    unConnectNumber?: string | undefined;
    addressData?: string | undefined;
    signalStrength?: string | undefined;
    lastUpdated: Date;
};

export type WaterHeaterDesiredState = Pick<WaterHeaterState, 'updateRate' | 'mode' | 'setPoint'>;

export type WaterHeaterResponse = {
    Success: '0';
    UpdateRate?: string;
    Mode?: string;
    SetPoint?: string;
}

export class WaterHeater {
    desiredState: WaterHeaterDesiredState = {};
    sensors = {};

    readonly deviceId: string;

    state: WaterHeaterState;

    constructor (deviceId: string) {
        this.deviceId = deviceId;
        this.state = {
            deviceId: this.deviceId,
            lastUpdated: new Date(),
        };
    }

    static fromStorage(state: WaterHeaterState): WaterHeater {
        const waterHeater = new WaterHeater(state.deviceId);
        waterHeater.state = { ...state, lastUpdated: new Date(state.lastUpdated) };
        if (state.availableModes) {
            waterHeater.state.availableModes = [...state.availableModes];
        }
        return waterHeater;
    }

    async bootstrap (queryParams: Record<string, string>) {
        LOGGER.trace({message: "Bootstrapping water heater", deviceId: this.deviceId});
        // await this.handleUpdateRequest(queryParams);
        // await this.createHomeAssistantConfig();
        // await this.listenForCommands();
    }

    // async createUpdateSensor (queryParams, key, type, options = {}) {
    //     LOGGER.trace({message: "Converting key to sensor", key});

    //     if (MAPPING[key] in this.sensors) {
    //         await this.sensors[MAPPING[key]].updateValue(queryParams[key]);
    //     } else {
    //         this.sensors[MAPPING[key]] = new type(MAPPING[key], this, queryParams[key], this.mqtt, options);
    //         await this.sensors[MAPPING[key]].bootstrap();
    //     }
    // }

    async handleUpdateRequest (queryParams: Record<string, unknown>) {
        const numericValue = (key: string, value: string): number | undefined => {
            if (value === '') return undefined;
            const number = Number(value);
            if (!Number.isFinite(number)) throw new Error(`Invalid numeric value for ${key}`);
            return number;
        };

        const nextState = { ...this.state, lastUpdated: new Date(this.state.lastUpdated) };
        if (this.state.availableModes) {
            nextState.availableModes = [...this.state.availableModes];
        }
        for (const [key, value] of Object.entries(queryParams)) {
            if (!Object.hasOwn(MAPPING, key) || key === 'Password' || key === 'DeviceText') continue;
            if (typeof value !== 'string') throw new Error(`Invalid value for ${key}`);
            switch (key) {
                case 'ModuleApi': nextState.moduleAPI = value; break;
                case 'ModFwVer': nextState.moduleFirmwareVersion = value; break;
                case 'MasterFwVer': nextState.masterFirmwareVersion = value; break;
                case 'MasterModelId': nextState.masterModelId = value; break;
                case 'DisplayFwVer': nextState.displayFirmwareVersion = value; break;
                case 'WifiFwVer': nextState.wifiFirmwareVersion = value; break;
                case 'UpdateRate': nextState.updateRate = numericValue(key, value); break;
                case 'Mode': nextState.mode = value; break;
                case 'SetPoint': nextState.setPoint = numericValue(key, value); break;
                case 'Units': nextState.units = value; break;
                case 'LeakDetect': nextState.leakDetected = value; break;
                case 'MaxSetPoint': nextState.maxSetPoint = numericValue(key, value); break;
                case 'Grid': nextState.grid = value; break;
                case 'AirFilterStatus': nextState.airFilterStatus = value; break;
                case 'CondensePumpFail': nextState.condensePumpFail = value; break;
                case 'AvailableModes': nextState.availableModes = value.split(','); break;
                case 'SystemInHeating': nextState.systemInHeating = value; break;
                case 'HotWaterVol': nextState.hotWaterVolume = value; break;
                case 'Leak': nextState.leak = value; break;
                case 'DryFire': nextState.dryFire = value; break;
                case 'ElementFail': nextState.elementFail = value; break;
                case 'TankSensorFail': nextState.tankSensorFail = value; break;
                case 'EcoError': nextState.ecoError = value; break;
                case 'MasterDispFail': nextState.masterDisplayFail = value; break;
                case 'SysSensorFail': nextState.systemSensorFail = value; break;
                case 'CompSensorFail': nextState.compSensorFail = value; break;
                case 'SystemFail': nextState.systemFail = value; break;
                case 'UpperTemp': nextState.upperTemperature = numericValue(key, value); break;
                case 'LowerTemp': nextState.lowerTemperature = numericValue(key, value); break;
                case 'FaultCodes': nextState.faultCodes = value; break;
                case 'UnConnectNumber': nextState.unConnectNumber = value; break;
                case 'AddrData': nextState.addressData = value; break;
                case 'SignalStrength': nextState.signalStrength = value; break;
            }
        }

        nextState.lastUpdated = new Date();
        this.state = nextState;
    }

    toStorage (): WaterHeaterState {
        const snapshot = { ...this.state, lastUpdated: new Date(this.state.lastUpdated) };
        if (this.state.availableModes) {
            snapshot.availableModes = [...this.state.availableModes];
        }
        return snapshot;
    }

    getDesiredStateLimits () {
        return {
            setPoint: { min: 60, max: this.state.maxSetPoint ?? 140 },
            updateRate: { min: 30, max: 600 },
        };
    }

    validateDesiredState (desiredState: WaterHeaterDesiredState) {
        // check that the desired mode is available
        if (desiredState.mode !== undefined && !this.state.availableModes?.includes(desiredState.mode)) {
            throw new Error(`Desired mode ${desiredState.mode} is not available`);
        }

        // check that the desired setPoint is within the allowed range
        if (desiredState.setPoint !== undefined) {
            const { min: minSetPoint, max: maxSetPoint } = this.getDesiredStateLimits().setPoint;
            if (desiredState.setPoint < minSetPoint || desiredState.setPoint > maxSetPoint) {
                throw new Error(`Desired setPoint ${desiredState.setPoint} is out of range (${minSetPoint}-${maxSetPoint})`);
            }
        }

        // check that the desired updateRate is within the allowed range
        if (desiredState.updateRate !== undefined) {
            const { min: minUpdateRate, max: maxUpdateRate } = this.getDesiredStateLimits().updateRate;
            if (desiredState.updateRate < minUpdateRate || desiredState.updateRate > maxUpdateRate) {
                throw new Error(`Desired updateRate ${desiredState.updateRate} is out of range (${minUpdateRate}-${maxUpdateRate})`);
            }
        }

    }

    setDesiredState (desiredState: WaterHeaterDesiredState) {
        this.validateDesiredState(desiredState);
        this.desiredState = {
            ...this.desiredState,
            ...desiredState
        };
    }

    toIngestResponse (): WaterHeaterResponse {
        const response: WaterHeaterResponse = {
            Success: "0",
        }

        if (this.desiredState.updateRate !== undefined && this.desiredState.updateRate !== this.state.updateRate) {
            response.UpdateRate = this.desiredState.updateRate.toFixed(0).toString();
        }
        if (this.desiredState.mode !== undefined && this.desiredState.mode !== this.state.mode && this.state.availableModes?.includes(this.desiredState.mode)) {
            response.Mode = this.desiredState.mode;
        }
        if (this.desiredState.setPoint !== undefined && this.desiredState.setPoint.toFixed(0).toString() !== this.state.setPoint?.toFixed(0).toString()) {
            response.SetPoint = this.desiredState.setPoint.toFixed(0).toString();
        }   

        return response;
    }

    generateDeviceConfig () {
        return {
            device: {
                "identifiers":[this.deviceId],
                "name":`Hot Water Heater ${this.deviceId}`,
                "model_id": this.state.masterModelId,
                "serial_number": this.deviceId,
                "sw_version": this.state.masterFirmwareVersion,
            }
        }
    }

    // generateModeMappingTemplate (inverse) {
    //     const mapping = {};

    //     for (const mode of this.availableModes) {
    //         if (mode in MODE_MAPPING) {
    //             if (inverse) {
    //                 mapping[MODE_MAPPING[mode]] = mode;
    //             } else {
    //                 mapping[mode] = MODE_MAPPING[mode];
    //             }
    //         }
    //     }

    //     return `{% set lookup = ${JSON.stringify(mapping)} %}{{- lookup[value] -}}`;
    // }
}