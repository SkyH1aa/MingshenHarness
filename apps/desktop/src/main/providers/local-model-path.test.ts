import { describe, expect, it } from "vitest";
import { isLocalModelPath } from "./local-model-path";

describe("local model source paths", () => {
  it.each([
    "\\\\server\\share\\config.json",
    "//server/share/config.json",
    "\\\\?\\C:\\config.json",
    "\\\\?\\UNC\\server\\share\\config.json",
    "\\\\.\\pipe\\example",
    "\\??\\C:\\config.json",
    "\\Device\\HarddiskVolume1\\config.json",
    "\\GLOBALROOT\\Device\\config.json",
    "C:\\data\\NUL.json",
    "C:\\data\\com1.txt",
    "C:\\data\\file.json:stream",
    "",
    "C:\\data\\bad\0file",
  ])("rejects unsafe Windows path %s", (path) => {
    expect(isLocalModelPath(path, "win32")).toBe(false);
  });

  it.each([
    "C:\\Users\\Example\\config.json",
    "D:/models/配置.json",
    "C:\\data\\console.json",
    "relative\\model.json",
    "Z:\\models\\config.json",
  ])("accepts ordinary Windows path syntax %s", (path) => {
    expect(isLocalModelPath(path, "win32")).toBe(true);
  });

  it("does not claim that drive-letter paths are physically local", () => {
    expect(isLocalModelPath("Z:\\possibly-mapped\\config.json", "win32")).toBe(true);
    expect(isLocalModelPath("//server/share/model.json", "linux")).toBe(false);
    expect(isLocalModelPath("/home/example/model.json", "linux")).toBe(true);
  });
});
