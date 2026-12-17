import { describe, expect, it } from "vitest";
import { staleBase } from "../reg/Qr";
import { backupStale, diskLow, uptime } from "./Status";

describe("状态页的小工具", () => {
  it("已运行时长", () => {
    expect(uptime(59)).toBe("0 分钟");
    expect(uptime(3 * 3600 + 5 * 60)).toBe("3 小时 5 分");
    expect(uptime(2 * 86400 + 4 * 3600)).toBe("2 天 4 小时");
    expect(uptime(-5)).toBe("0 分钟");
  });
  it("磁盘紧张：不到 5 GB 或不到 10%", () => {
    const G = 1024 ** 3;
    expect(diskLow(4 * G, 1000 * G)).toBe(true);
    expect(diskLow(50 * G, 1000 * G)).toBe(true);
    expect(diskLow(200 * G, 1000 * G)).toBe(false);
  });
  it("备份过期：超过两天，或服务跑了一小时还没备份过", () => {
    const now = 1_800_000_000;
    expect(backupStale(now - 3600, now, now - 86400)).toBe(false);
    expect(backupStale(now - 3 * 86400, now, now - 86400)).toBe(true);
    expect(backupStale(null, now, now - 600)).toBe(false);
    expect(backupStale(null, now, now - 7200)).toBe(true);
  });
});

describe("登记二维码的地址检查", () => {
  const current = ["http://192.168.112.254:8080", "http://DESKTOP-A1:8080"];
  it("旧 IP 提醒，当前 IP 不提醒", () => {
    expect(staleBase("http://192.168.112.1:8080", current)).toBe(true);
    expect(staleBase("http://192.168.112.254:8080", current)).toBe(false);
  });
  it("电脑名、域名判断不了，不提醒；拿不到当前地址也不提醒", () => {
    expect(staleBase("http://projector.lan:8080", current)).toBe(false);
    expect(staleBase("http://192.168.112.1:8080", [])).toBe(false);
  });
});
