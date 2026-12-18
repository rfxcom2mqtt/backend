// Mock js-yaml so we control parsing without depending on its behaviour.
jest.mock("js-yaml", () => ({
  __esModule: true,
  default: {
    load: jest.fn(),
  },
}));

// Mock fs so missing/empty files can be simulated without touching the disk.
jest.mock("fs", () => ({
  readFileSync: jest.fn(),
  existsSync: jest.fn(),
}));

import fs from "fs";

const yamlLoad = (require("js-yaml") as any).default.load;
const configLoader = require("../../config/settings/config-loader").default;

const readFileSync = fs.readFileSync as jest.Mock;
const existsSync = fs.existsSync as jest.Mock;

describe("config-loader", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    yamlLoad.mockReturnValue({ key: "value" });
  });

  it("returns the parsed YAML when the file exists and is not empty", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("key: value\n");

    expect(configLoader.load("/app/data/config.yml")).toEqual({ key: "value" });
    expect(readFileSync).toHaveBeenCalledWith("/app/data/config.yml", "utf8");
  });

  it("returns an empty object when the file does not exist", () => {
    existsSync.mockReturnValue(false);

    expect(configLoader.load("/app/data/config.yml")).toEqual({});
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it("returns an empty object when the file is empty", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("");

    expect(configLoader.load("/app/data/config.yml")).toEqual({});
  });

  it("returns an empty object when the file contains only whitespace", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("   \n\n  ");

    expect(configLoader.load("/app/data/config.yml")).toEqual({});
  });

  it("propagates YAML parse errors", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("invalid: yaml: content");
    const error = new Error("expected a document");
    (error as any).name = "YAMLException";
    yamlLoad.mockImplementation(() => {
      throw error;
    });

    expect(() => configLoader.load("/app/data/config.yml")).toThrow(error);
  });
});
