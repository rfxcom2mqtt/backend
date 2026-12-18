import fs from "fs";
import yaml from "js-yaml";
import { KeyValue } from "../../core/models";

/**
 * Simple replacement for node-config-yaml to avoid shelljs warnings
 */
export default {
  load: (file: string): KeyValue => {
    try {
      // The application can be configured entirely through environment
      // variables, so a missing or empty config file is valid and must not
      // crash startup (like node-config-yaml's readIfExists did before).
      if (!fs.existsSync(file)) {
        return {};
      }
      const content = fs.readFileSync(file, "utf8");
      if (!content.trim()) {
        return {};
      }
      return (yaml.load(content) as KeyValue) || {};
    } catch (error: any) {
      if (error.name === "YAMLException") {
        error.file = file;
      }
      throw error;
    }
  },
};
