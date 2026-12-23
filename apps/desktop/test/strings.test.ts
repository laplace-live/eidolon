// No string is blank, the English labels are Title Case by apps/web's own rule, and what the web
// app names too reads the same there in Chinese.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { titleCase } from "../../web/scripts/title-case.ts";
import { type ServerStop, STRINGS, type Strings, shellLanguage } from "../src/main/strings.ts";
import { LANGUAGES } from "../src/shared/bridge.ts";

const ROOT = join(import.meta.dirname, "../../..");
const en = STRINGS.en;
const zh = STRINGS["zh-Hans"];

/** The web app's Chinese for the English `id`, from its catalog. */
function webChinese(id: string): string {
  // A Windows checkout's catalog has CRLF line ends under Git's default autocrlf.
  const lines = readFileSync(join(ROOT, "apps/web/src/locales/zh-Hans.po"), "utf8").split(/\r?\n/);
  const msgstr = lines[lines.indexOf(`msgid ${JSON.stringify(id)}`) + 1] ?? "";
  if (!msgstr.startsWith("msgstr ")) throw new Error(`apps/web has no ${id}`);
  return JSON.parse(msgstr.slice("msgstr ".length)) as string;
}

describe("STRINGS", () => {
  test("none is blank, in either language", () => {
    for (const language of LANGUAGES) {
      const blank = Object.values(STRINGS[language])
        .flatMap((group: object) => Object.entries(group))
        .filter(([, value]) => typeof value === "string" && value.trim() === "")
        .map(([key]) => `${language} ${key}`);
      expect(blank).toEqual([]);
    }
  });

  test("every English label is Title Case, as AGENTS.md and apps/web's rule have it", () => {
    expect(Object.values(en.label)).toContain("Paste and Match Style");
    const wrong = Object.entries(en.label)
      .filter(([, label]) => titleCase(label) !== label)
      .map(([key, label]) => `${key}: "${label}" → "${titleCase(label)}"`);
    expect(wrong).toEqual([]);
  });

  test("a title phrased as a sentence keeps sentence case", () => {
    const titles = [
      en.text.serverStopped,
      en.text.windowFailed,
      en.text.held,
      en.text.hideNoticeTitle,
      en.text.microphoneTitle,
      en.text.chooseFolder,
      en.text.installCommandPrompt,
      en.text.removeCommandPrompt,
    ];
    expect(titles.filter((title) => titleCase(title) === title)).toEqual([]);
  });

  test("a notification's lines are sentence case, ending with no stop, in both languages", () => {
    const lines = ({ notice, chatNotice: { photo, photos, voice } }: Strings) => [
      ...Object.values(notice),
      photo,
      photos(2),
      voice,
    ];
    expect(lines(en).filter((line) => titleCase(line) === line)).toEqual([]);
    for (const strings of [en, zh]) {
      expect(lines(strings).filter((line) => /[.。!！]$/.test(line))).toEqual([]);
    }
  });

  test("macOS's password prompt names the terminal command and the folder it changes", () => {
    for (const { text } of [en, zh]) {
      for (const prompt of [text.installCommandPrompt, text.removeCommandPrompt]) {
        expect(prompt).toContain("eidolon");
        expect(prompt).toContain("/usr/local/bin");
      }
    }
  });

  test("the updater's boxes name the versions, and Download as its button reads", () => {
    for (const { text } of [en, zh]) {
      expect(text.updateAvailableTitle("1.2.3")).toContain("1.2.3");
      expect(text.updateAvailable("1.2.2")).toContain("1.2.2");
      expect(text.updateDownloaded("1.2.3")).toContain("1.2.3");
      expect(text.upToDate("1.2.3")).toContain("1.2.3");
    }
    expect(en.text.updateAvailable("1.2.2")).toContain(`Click ${en.label.download} `);
    expect(zh.text.updateAvailable("1.2.2")).toContain(`「${zh.label.download}」`);
  });

  test("names the Help menu, Show Logs and the tray icon as the web app's desktop copy does", () => {
    const help = "Eidolon hit an internal error. Show Logs in the Help menu has the details.";
    const tray =
      "Eidolon hit an internal error. Show Logs in the tray icon's menu has the details.";
    expect(help).toContain(`${en.label.showLogs} in the ${en.label.helpMenu} menu`);
    expect(webChinese(help)).toContain(`「${zh.label.helpMenu}」菜单的「${zh.label.showLogs}」`);
    expect(webChinese(tray)).toContain("托盘图标");
    expect(en.text.hideNotice).toContain("tray icon");
    expect(zh.text.hideNotice).toContain("托盘图标");
    expect(zh.text.failed).toContain(`「${zh.label.showLogs}」`);
    expect(webChinese("Try Again")).toBe(zh.label.tryAgain);
    expect(webChinese("Cancel")).toBe(zh.label.cancel);
    expect(webChinese("Restart")).toBe(zh.label.restart);
    expect(`${webChinese("Settings")}…`).toBe(zh.label.settings);
  });

  test("her menu's words are the web app's Chinese where its catalog has them", () => {
    expect(webChinese("Desktop Companion")).toBe(zh.label.desktopCompanion);
    expect(webChinese("Call")).toBe(zh.label.call);
    expect(webChinese("Hang Up")).toBe(zh.label.hangUp);
    expect(webChinese("Appearance")).toBe(zh.label.appearance);
    expect(webChinese("As Exported")).toBe(zh.label.asExported);
    expect(webChinese("Mute your mic")).toBe(zh.label.muteMicrophone);
    expect(webChinese("Unmute your mic")).toBe(zh.label.unmuteMicrophone);
  });

  test("names the holder of the data home by what its lock and refusal tell", () => {
    expect(en.text.heldDetail({ pid: 4821, port: 7860 })).toBe(
      "It runs as process 4821 on port 7860. This window can't connect to it. Quit it, then try again.",
    );
    expect(en.text.heldDetail({ pid: 4821, port: null })).toBe(
      "It runs as process 4821. This window can't connect to it. Quit it, then try again.",
    );
    expect(en.text.heldDetail({ pid: null, port: 7860 })).toBe(
      "It runs on port 7860. This window can't connect to it. Quit it, then try again.",
    );
    expect(en.text.heldDetail({ pid: null, port: null })).toBe(
      "This window can't connect to it. Quit it, then try again.",
    );
    expect(zh.text.heldDetail({ pid: 4821, port: 7860 })).toBe(
      "它的进程号是 4821，端口是 7860。这个窗口无法连接到它。请先退出它，然后重试。",
    );
    expect(zh.text.heldDetail({ pid: null, port: null })).toBe(
      "这个窗口无法连接到它。请先退出它，然后重试。",
    );
  });

  test("says why the server stopped, as a sentence, in both languages", () => {
    const said = (stop: ServerStop) => [en, zh].map(({ text }) => text.serverStop(stop));
    expect(said({ reason: "exited", code: 1, signal: null })).toEqual([
      "It exited with code 1.",
      "它退出了，退出码为 1。",
    ]);
    expect(said({ reason: "exited", code: null, signal: "SIGKILL" })).toEqual([
      "It was ended by SIGKILL.",
      "它被 SIGKILL 信号结束了。",
    ]);
    expect(said({ reason: "exited" })).toEqual(["It exited.", "它退出了。"]);
    for (const reason of ["no-listening", "token", "unanswered", "error"] as const) {
      expect(said({ reason })).toEqual([
        expect.stringMatching(/^[A-Z].*\.$/),
        expect.stringMatching(/。$/),
      ]);
    }
  });

  test("counts what a quit or a restart stops in Chinese", () => {
    expect(zh.text.quitDetail({ calls: 2, tasks: 0, jobs: 1 })).toBe(
      "2 个通话和 1 个作业会在退出时中断。",
    );
    expect(zh.text.quitDetail({ calls: 0, tasks: 3, jobs: 0 })).toBe("3 个任务会在退出时中断。");
    expect(zh.text.restartDetail({ calls: 1, tasks: 2, jobs: 1 })).toBe(
      "通话、2 个任务和 1 个作业会在重启时中断。",
    );
  });

  test("says unsaved changes will be lost in the studio's own words, after what else stops", () => {
    expect(zh.text.unsavedLost(null)).toBe(webChinese(en.text.unsavedLost(null)));
    expect(zh.text.unsavedLost(zh.text.quitDetail({ calls: 1, tasks: 0, jobs: 2 }))).toBe(
      "通话和 2 个作业会在退出时中断。未保存的修改将会丢失。",
    );
  });
});

describe("shellLanguage", () => {
  test("is the page's once it has reported one", () => {
    expect(shellLanguage("zh-Hans", ["en-US"])).toBe("zh-Hans");
    expect(shellLanguage("en", ["zh-Hans-CN"])).toBe("en");
  });

  test("before that, the system's first Chinese or English preference, else English", () => {
    expect(shellLanguage(null, ["fr-FR", "zh-Hant-TW", "en-US"])).toBe("zh-Hans");
    expect(shellLanguage(null, ["ZH-CN"])).toBe("zh-Hans");
    expect(shellLanguage(null, ["en-GB", "zh-Hans-CN"])).toBe("en");
    expect(shellLanguage(null, ["fr-FR", "de"])).toBe("en");
    expect(shellLanguage(null, [])).toBe("en");
  });
});
