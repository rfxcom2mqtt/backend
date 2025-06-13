import rfxcom from "rfxcom";
import { SettingDevice, settingsService } from "../../config/settings";
import { loggerFactory } from "../../utils/logger";
import MockRfxcom from "./Mock";

import {
  RfxcomInfo,
  RfxcomEvent,
  Lighting2Event,
  Lighting4Event,
  Lighting1Event,
  Lighting6Event,
} from "../../core/models/rfxcom";
import IRfxcom, {
  CommandPayload,
  OnStatusCallback,
  RfxcomEventHandler,
  StatusCallback,
} from "../../core/services/rfxcom.service";

const logger = loggerFactory.getLogger("RFXCOM");

export function getRfxcomInstance(): IRfxcom {
  return settingsService.get().rfxcom.usbport === "mock"
    ? new MockRfxcom()
    : new Rfxcom();
}

export default class Rfxcom implements IRfxcom {
  private debug: boolean;
  private rfxtrx: rfxcom.RfxCom;

  constructor() {
    this.debug = this.getConfig().debug ? this.getConfig().debug : false;
    this.rfxtrx = new rfxcom.RfxCom(this.getConfig().usbport, {
      debug: this.debug,
    });
  }

  private getConfig() {
    return settingsService.get().rfxcom;
  }

  private getRfxcomDevices() {
    return Object.keys(rfxcom);
  }

  get() {
    return this.rfxtrx;
  }

  isGroup(payload: RfxcomEvent): boolean {
    if (payload.type === "lighting2") {
      const lighting2Payload = payload as Lighting2Event;
      return (
        lighting2Payload.commandNumber === 3 ||
        lighting2Payload.commandNumber === 4
      );
    }
    if (payload.type === "lighting1") {
      const lighting1Payload = payload as Lighting1Event;
      return (
        lighting1Payload.commandNumber === 5 ||
        lighting1Payload.commandNumber === 6
      );
    }
    if (payload.type === "lighting6") {
      const lighting6Payload = payload as Lighting6Event;
      return (
        lighting6Payload.commandNumber === 2 ||
        lighting6Payload.commandNumber === 3
      );
    }
    return false;
  }

  async initialise(): Promise<void> {
    logger.info(`Connecting to RFXCOM at ${this.getConfig().usbport}`);
    return new Promise((resolve, reject) => {
      this.rfxtrx.initialise(function (error: Error | null) {
        if (error) {
          logger.error("Unable to initialise the RFXCOM device");
          reject("Unable to initialise the RFXCOM device");
        } else {
          logger.info("RFXCOM device initialised");
          resolve();
        }
      });
    });
  }

  private validRfxcomDevice(device: string) {
    return (
      this.getRfxcomDevices().find(
        (rfxcomDevice) => device === rfxcomDevice,
      ) !== undefined
    );
  }

  private validRfxcomDeviceFunction(device: string, deviceFunction: string) {
    if (rfxcom[device] === undefined) {
      return false;
    }

    const deviceFunctions = Object.getOwnPropertyNames(
      rfxcom[device].prototype,
    );
    return (
      deviceFunctions.find(
        (rfxcomDeviceFunction) => rfxcomDeviceFunction === deviceFunction,
      ) !== undefined
    );
  }

  protected enableRFXProtocols() {
    const config = this.getConfig();
    this.rfxtrx.enableRFXProtocols(
      config.receive,
      function (evt: Record<string, unknown>) {
        logger.info("RFXCOM enableRFXProtocols : " + config.receive);
      },
    );
  }

  getStatus(callback: StatusCallback) {
    this.rfxtrx.getRFXStatus(function (error: Error | null) {
      if (error) {
        logger.error("Healthcheck: RFX Status ERROR");
        callback("offline");
      } else {
        callback("online");
      }
    });
  }

  onStatus(callback: OnStatusCallback) {
    logger.info("RFXCOM listen status event");
    this.rfxtrx.on("status", function (evt: Record<string, unknown>) {
      const json = JSON.stringify(
        evt,
        function (key, value) {
          if (key === "subtype" || key === "seqnbr" || key === "cmnd") {
            return undefined;
          }
          return value;
        },
        2,
      );
      logger.info("RFXCOM listen status : " + json);
      if (json !== undefined) {
        logger.info("RFXCOM listen status : " + json);
        callback(JSON.parse(json) as RfxcomInfo);
      }
    });
  }

  onCommand(
    deviceType: string,
    entityName: string,
    payload: CommandPayload | string,
    deviceConf?: SettingDevice,
  ) {
    if (deviceType?.toLowerCase() === "rfy") {
      this.onCommandRfy(deviceType, entityName, payload, deviceConf);
      return;
    }
    this.onCommandDefault(deviceType, entityName, payload, deviceConf);
  }

  private onCommandRfy(
    deviceType: string,
    entityName: string,
    payload: CommandPayload | string,
    deviceConf?: SettingDevice,
  ) {
    logger.debug(
      `Use RFY command: {"deviceType": "${deviceType}", "entityName": "${entityName}", "payload": "${payload}", "deviceConf": "${JSON.stringify(deviceConf)}"}`,
    );

    var self = this;
    var deviceIds = deviceConf ? [deviceConf.id] : entityName.split(",");
    // with this line of code we are able to use this id of the MQTT Topic without config file declaration :)
    deviceIds.forEach(function (deviceId) {
      try {
        var payloadObj =
          typeof payload === "string" ? JSON.parse(payload) : payload;
        var blindsMode =
          deviceConf?.blindsMode ||
          (typeof payload !== "string" ? payloadObj.blindsMode : undefined) ||
          "EU";
        var subtype =
          deviceConf?.subtype ||
          (typeof payload !== "string" ? payloadObj.subtype : undefined) ||
          "RFY";
        var rfy = new rfxcom.Rfy(self.rfxtrx.get(), subtype, {
          venetianBlindsMode: blindsMode,
        });
        logger.info(
          `Send command '${payloadObj.command}' to deviceid: ${deviceId}, devicename: ${deviceConf?.name}`,
        );
        rfy.doCommand([deviceId, "1"], payloadObj.command);
      } catch (error) {
        logger.error(
          `Payload is not a valid json format ${payload}, this command would be skipped.`,
        );
      }
    });
  }

  private onCommandDefault(
    deviceType: string,
    entityName: string,
    payload: CommandPayload | string,
    deviceConf?: SettingDevice,
  ) {
    let transmitRepetitions: number | undefined;
    let subtype: string;

    if (!this.validRfxcomDevice(deviceType)) {
      logger.warn(deviceType + " is not a valid device");
      return;
    }

    // Handle string vs object payload
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload) as CommandPayload;
      } catch (error) {
        logger.error(`Payload is not a valid json format: ${payload}`);
        return;
      }
    }

    // We will need subType from payload
    subtype = payload.subtype || "";

    const deviceFunction = payload.deviceFunction || "";

    if (
      !deviceFunction ||
      !this.validRfxcomDeviceFunction(deviceType, deviceFunction)
    ) {
      logger.warn(
        deviceFunction + " is not a valid device function on " + deviceType,
      );
      return;
    }
    // We may also get a value from the payload to use in the device function
    const value = payload.value;
    let deviceOptions = payload.deviceOptions;

    // Get device config if available
    if (deviceConf instanceof Object) {
      if (deviceConf.id !== undefined) {
        entityName = deviceConf.id;
      }

      if (deviceConf.type !== undefined) {
        if (!this.validRfxcomDevice(deviceConf.type)) {
          throw new Error(deviceConf.type + " from config: not a valid device");
        }

        deviceType = deviceConf.type;
      }

      deviceOptions = deviceConf.options;

      if (deviceConf.subtype !== undefined) {
        subtype = deviceConf.subtype;
      }

      transmitRepetitions = deviceConf.repetitions;
    }

    if (subtype === undefined) {
      throw new Error("subtype not defined in payload or config");
    }

    // Instantiate the device class
    let device;
    if (deviceOptions) {
      device = new rfxcom[this.capitalize(deviceType)](
        this.rfxtrx.get(),
        subtype,
        deviceOptions,
      );
    } else {
      device = new rfxcom[deviceType](this.rfxtrx.get(), subtype);
    }

    const repeat: number = transmitRepetitions ? transmitRepetitions : 1;
    for (let i: number = 0; i < repeat; i++) {
      // Execute the command with optional value
      if (value) {
        device[deviceFunction](entityName, value);
      } else {
        device[deviceFunction](entityName);
      }

      logger.debug(
        deviceType +
          " " +
          entityName +
          "[" +
          deviceFunction +
          "][" +
          value +
          "]",
      );
    }
  }

  onDisconnect(callback: (evt: Record<string, unknown>) => void) {
    logger.info("RFXCOM listen disconnect event");
    this.rfxtrx.on("disconnect", function (evt: Record<string, unknown>) {
      callback(evt);
      logger.info("RFXCOM Disconnected");
    });
  }

  subscribeProtocolsEvent(callback: RfxcomEventHandler) {
    if (this.getConfig().receive) {
      // Subscribe to specific rfxcom events
      this.getConfig().receive.forEach((protocol: string) => {
        logger.info("RFXCOM listen event for protocol : " + protocol);
        this.rfxtrx.on(protocol, (evt: RfxcomEvent, packetType: string) => {
          logger.info("receive " + protocol);
          // Add type to event
          evt.type = protocol;
          evt.deviceName = rfxcom.deviceNames[packetType][evt.subtype];
          let deviceId = evt.id;
          if (evt.type === "lighting4") {
            deviceId = (evt as Lighting4Event).data;
          }
          evt.group = this.isGroup(evt);
          evt.subTypeValue = this.getSubType(evt.type, evt.subtype.toString());
          callback(protocol, evt as RfxcomEvent);
        });
      });
    }
  }

  getSubType(type: string, subType: string): string {
    let returnValue = "";
    if (rfxcom.packetNames[type] !== undefined) {
      if (rfxcom[type] !== undefined) {
        Object.keys(rfxcom[type]).forEach(function (subTypeName: string) {
          if (parseInt(subType) === parseInt(rfxcom[type][subTypeName])) {
            returnValue = subTypeName;
          }
        });
      }
    }

    return returnValue;
  }

  stop() {
    logger.info("Disconnecting from RFXCOM");
    this.rfxtrx.close();
  }

  sendCommand(
    deviceType: string,
    subTypeValue: string,
    command: string | undefined,
    entityName: string,
  ) {
    if (command !== undefined) {
      logger.debug(
        "send rfxcom command : " +
          command +
          " for device :" +
          deviceType +
          "." +
          entityName,
      );
      const subType = this.getSubType(deviceType, subTypeValue);
      const device = new rfxcom[this.capitalize(deviceType)](
        this.rfxtrx.get(),
        subType,
      );
      device[command](entityName);
    }
  }

  private capitalize(str: string): string {
    return str.slice(0, 1).toUpperCase() + str.slice(1);
  }
}
