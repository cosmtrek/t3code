import { describe, expect, it } from "vite-plus/test";

import { botMessagePreview, plainPreview } from "./text.ts";

const bot = (text: string) => botMessagePreview({ role: "bot", text });

describe("plainPreview", () => {
  it("cleans real and flattened Markdown blocks", () => {
    const report =
      "当前 `t3code` 最新进展： ### 1. 进行中 - **[同步上游 0.1.13 并发布三端版本](t3-thread://v2/env/sync)**：已推送… ### 2. 已完成 - **[修复 bot 消息延迟显示](t3-thread://v2/env/fix)**";
    expect(bot(report)).toBe(
      "进行中 同步上游 0.1.13 并发布三端版本：已推送… 已完成 修复 bot 消息延迟显示",
    );
    expect(bot("阶段进展同步：> - First * Second 3. Third")).toBe("First Second Third");
    expect(bot("Update: ### Review\n> * Ready")).toBe("Review\nReady");
  });

  it("keeps URLs, times, attachments, and text without a leading clause", () => {
    for (const text of [
      "https://example.com:443/report at 10:30",
      "10:30 check the report",
      "See https://example.com at 10:30",
      "[Image] [File] screenshot: before.png",
      "Status:",
      "阶段进展同步：",
      "This is a longer sentence with context: the rest is part of the same thought",
    ]) {
      expect(bot(text)).toBe(text);
    }
  });

  it("keeps the opening clause of user messages and errors", () => {
    expect(botMessagePreview({ role: "user", text: "修一下：标题太长" })).toBe(
      "You: 修一下：标题太长",
    );
    expect(botMessagePreview({ role: "error", text: "Error: rate limited" })).toBe(
      "Error: rate limited",
    );
    expect(botMessagePreview(null)).toBe("No messages yet");
  });

  it("keeps thread link labels without exposing their destinations", () => {
    expect(plainPreview("[Review](<t3-thread://v2/env/thread>) <t3-thread://v1/other>")).toBe(
      "Review Thread",
    );
  });

  it("drops Markdown marks but keeps underscores inside names", () => {
    expect(plainPreview("### 1. **`plugin_gw` 真实调用**\n> _note_ TRUSTED_CALLERS")).toBe(
      "plugin_gw 真实调用\nnote TRUSTED_CALLERS",
    );
    expect(bot("结构图：![Bot 结构图](/home/user/a.png) 见 [文档](https://example.com)")).toBe(
      "结构图：Bot 结构图 见 文档",
    );
  });
});
