import { SettingDevice, settingsService } from "../config/settings";
import Discovery from "../adapters/discovery";
import { IMqtt, getMqttInstance } from "../adapters/mqtt";
import Server from "../application";
import { BridgeInfo, DeviceStateStore, Action } from "./models";
import { MQTTMessage } from "./models/mqtt";
import { RfxcomInfo } from "./models/rfxcom";
import utils from "../utils/utils";
import { logger } from "../utils/logger";
import State, { DeviceStore } from "./store/state";
import cron from "node-cron";
import { getRfxcomInstance } from "../adapters/rfxcom";
import IRfxcom from "./services/rfxcom.service";
import { MqttEventListener } from "./services/mqtt.service";

export default class Controller implements MqttEventListener {
  private rfxBridge?: IRfxcom;
  private mqttClient?: IMqtt;
  private discovery?: Discovery;
  private server?: Server;
  protected state?: State;
  protected device?: DeviceStore;
  protected bridgeInfo = new BridgeInfo();

  private exitCallback: (code: number, restart: boolean) => void;

  constructor(exitCallback: (code: number, restart: boolean) => void) {
    this.exitCallback = exitCallback;
    this.reload();
  }

  reload() {
    const config = settingsService.read();
    logger.info("configuration : " + JSON.stringify(config));
    if (config.frontend.enabled) {
      this.server = new Server();
    }
    this.state = new State();
    this.device = new DeviceStore();
    this.mqttClient = getMqttInstance();
    this.rfxBridge = getRfxcomInstance();
    this.discovery = new Discovery(
      this.mqttClient,
      this.rfxBridge,
      this.state,
      this.device,
    );
    if (config.frontend.enabled) {
      logger.info("Server enable Api");
      this.server!.enableApi(
        this.device,
        this.state,
        this.discovery,
        this.bridgeInfo,
        (action: Action) => this.runAction(action),
      );
    }
    this.mqttClient.addListener(this.discovery);
    this.mqttClient.addListener(this);
  }

  async runAction(action: Action) {
    if (action.type === "bridge") {
      this.runBridgeAction(action.action);
    } else if (action.type === "device") {
      this.runDeviceAction(action.deviceId, action.entityId, action.action);
    }
  }

  async runDeviceAction(deviceId: string, entityId: string, action: string) {
    const deviceState = this.device?.get(deviceId);
    if (deviceState) {
      const device = new DeviceStateStore(deviceState);
      this.discovery?.onMQTTMessage({
        topic: device.getCommandTopic(
          this.mqttClient?.topics.base + "/cmd/",
          entityId,
        ),
        message: action,
      });
    }
  }

  async runBridgeAction(action: string) {
    logger.info(action);
    if (action === "restart") {
      await this.stop(true);
      this.reload();
      await this.start();
    } else if (action === "stop") {
      await this.stop(false);
    } else if (action === "reset_devices") {
      this.device?.reset();
    } else if (action === "reset_state") {
      this.state?.reset();
    }
  }

  async startMqtt() {
    // MQTT
    try {
      await this.mqttClient?.connect();
    } catch (error: any) {
      logger.error(`MQTT failed to connect, exiting...`);
      await this.rfxBridge?.stop();
      await this.exitCallback(1, false);
    }
  }

  async start(): Promise<void> {
    logger.info("Controller Starting");
    this.server?.start();
    this.device?.start();
    this.discovery?.start();
    try {
      await this.rfxBridge?.initialise();
    } catch (error: any) {
      logger.error("Failed to start Rfxcom");
      logger.error("Exiting...");
      logger.error(error.stack);
    }

    await this.startMqtt();

    this.rfxBridge?.subscribeProtocolsEvent((type: any, evt: any) =>
      this.sendToMQTT(type, evt),
    );

    const mqttClient = this.mqttClient;
    const hass = this.discovery;
    const config = settingsService.get();
    const bridgeInfo = this.bridgeInfo;
    const version = utils.getRfxcom2MQTTVersion();
    // RFXCOM Status
    this.rfxBridge?.onStatus(function (coordinatorInfo: RfxcomInfo) {
      bridgeInfo.coordinator = coordinatorInfo;
      bridgeInfo.version = version;
      bridgeInfo.logLevel = config ? config.loglevel : "info";
      mqttClient?.publish(
        mqttClient.topics.info,
        JSON.stringify(bridgeInfo),
        (error: any) => {},
      );
      if (config?.homeassistant?.discovery) {
        hass?.publishDiscoveryToMQTT({ device: false, payload: bridgeInfo });
      }
    });

    // RFXCOM Disconnect
    this.rfxBridge?.onDisconnect(function (evt: any) {
      mqttClient?.publish("disconnected", "disconnected", (error: any) => {});
    });

    this.scheduleHealthcheck();
    logger.info("Started");
  }

  async stop(restart = false): Promise<void> {
    this.device?.stop();
    await this.discovery?.stop();
    await this.mqttClient?.disconnect();
    await this.rfxBridge?.stop();
    await this.server?.stop();
    await this.exitCallback(0, restart);
  }

  scheduleHealthcheck() {
    if (settingsService.get().healthcheck.enabled) {
      cron.schedule(settingsService.get().healthcheck.cron, () => {
        logger.debug("Healthcheck");
        const mqttClient = this.mqttClient;

        const stop = this.stop;
        this.rfxBridge?.getStatus(function (status: string) {
          mqttClient?.publishState(status);
          if (status === "offline") {
            stop();
          }
        });
      });
    }
  }

  subscribeTopic(): string[] {
    return [settingsService.get().mqtt.base_topic + "/command/#"];
  }
  // RFXCOM Transmit
  onMQTTMessage(data: MQTTMessage) {
    const dn = data.topic.split("/");
    if (dn[0] != settingsService.get().mqtt.base_topic) {
      logger.warn(
        "Topic Error, should start with " +
          settingsService.get().mqtt.base_topic,
      );
      return;
    }

    if (dn[1] === "command") {
      const deviceType = dn[2];
      let entityName = dn[3];
      // Used for units and forms part of the device id
      if (dn[4] !== undefined && dn[4].length > 0) {
        entityName += "/" + dn[4];
      }

      const deviceConf = settingsService
        .get()
        .devices.find((dev: SettingDevice) => dev.name === entityName);
      this.rfxBridge?.onCommand(
        deviceType,
        entityName,
        data.message,
        deviceConf,
      );
      return;
    }

    logger.warn(
      "Topic Error, should start with " +
        settingsService.get().mqtt.base_topic +
        "/command",
    );
    return;
  }

  sendToMQTT(type: any, evt: any) {
    logger.info("receive from rfxcom : " + JSON.stringify(evt));
    // Add type to event!
    evt.type = type;

    let deviceId = evt.id;
    if (type === "lighting4") {
      deviceId = evt.data;
    }

    // Define default topic entity
    let topicEntity = deviceId;

    const json = JSON.stringify(evt, null, 2);
    const payload = JSON.parse(json);

    // Convert batteryLevel from RFXCOM raw 4-bit value (0-9) to percentage (0-100%)
    // Formula: percentage = (raw_value + 1) * 10
    if (payload.batteryLevel !== undefined) {
      payload.batteryLevel = (payload.batteryLevel + 1) * 10;
    }
    const updatedJson = JSON.stringify(payload);

    if (payload.unitCode !== undefined && !payload.group) {
      topicEntity += "/" + payload.unitCode;
    }

    // if (payload.type == "temperaturehumidity1") {
    //   topicEntity += "/" + payload.unitCode;
    //   this.mqttClient?.publish(
    //     this.mqttClient.topics.devices + "/" + topicEntity,
    //     json,
    //     (error: any) => {},
    //   );
    // }

    if (
      payload.unitCode == undefined &&
      (payload.temperature ||
        payload.humidity ||
        payload.barometer ||
        payload.weight)
    ) {
      // topicEntity += "/" + payload.unitCode;
      this.mqttClient?.publish(
        this.mqttClient.topics.devices + "/" + topicEntity,
        updatedJson,
        (error: any) => {},
      );
    }

    this.mqttClient?.publish(
      this.mqttClient.topics.devices + "/" + topicEntity,
      updatedJson,
      (error: any) => {},
    );

    if (settingsService.get().homeassistant?.discovery) {
      this.discovery?.publishDiscoveryToMQTT({
        device: true,
        payload: payload,
      });
    }
  }
}

module.exports = Controller;
