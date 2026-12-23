// The desktop updater's UI and check flow: the title-bar badge, UpdateDialog's states, and
// checkForUpdates()' toast and dialog outcomes.
import { createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as dialog from "@/components/ui/dialog";
import {
  DESKTOP_PACKAGE,
  type EidolonDesktop,
  type ReleaseNoteEntry,
  setUpdateState,
  type UpdateState,
} from "@/lib/desktop";
import { checkForUpdates, setUpdateOpen, updateOpen } from "@/lib/update-check";
import { markup, mountApp } from "@/test/app";
import { desktopApp } from "@/test/desktop";
import { showDialogs } from "@/test/parts";
import { soon } from "@/test/soon";
import { UpdateDialog, UpdateDialogHost } from "./update-dialog";
import { UpdateVersion } from "./update-version";

const NOTES: readonly ReleaseNoteEntry[] = [
  {
    date: "2026-11-26T10:00:00Z",
    versions: { [DESKTOP_PACKAGE]: "0.7.0" },
    items: [{ kind: "feature", packages: [DESKTOP_PACKAGE], text: "Show updates in app" }],
  },
];

beforeEach(showDialogs);

afterEach(() => {
  setUpdateState({ phase: "unsupported" });
  setUpdateOpen(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the title bar's badge names the version on offer, with an icon for its phase, and is absent until there is one", () => {
  for (const phase of ["unsupported", "checking"] as const) {
    setUpdateState({ phase });
    expect(markup(createElement(UpdateVersion))).toBe("");
  }
  const version = "0.7.0";
  for (const update of [
    { phase: "available", version, notes: [] },
    { phase: "downloading", version, percent: 45 },
    { phase: "downloaded", version, notes: [] },
    { phase: "installing", version, notes: [] },
    { phase: "error", version, message: "network drop" },
  ] satisfies UpdateState[]) {
    setUpdateState(update);
    const badge = markup(createElement(UpdateVersion));
    expect(badge).toContain("v0.7.0");
    expect(badge).toContain('aria-label="Show Update Status"');
    expect(badge, update.phase).toContain("<svg");
  }
});

describe("UpdateDialog", () => {
  const render = (update: UpdateState) =>
    markup(
      createElement(UpdateDialog, {
        open: true,
        onOpenChange() {},
        update,
        appVersion: "0.6.0",
      }),
    );

  test("available shows version comparison, badged release notes, and Skip/Later/Update actions", () => {
    const html = render({ phase: "available", version: "0.7.0", notes: NOTES });
    expect(html).toContain("Update Available");
    expect(html).toContain("v0.7.0 is ready to download. You&#x27;re on v0.6.0.");
    expect(html).toContain(">New<");
    expect(html).toContain("Show updates in app");
    expect(html).toContain("whitespace-pre-line");
    expect(html).toContain("Skip This Version");
    expect(html).toContain("Later");
    expect(html).toContain(">Update<");
  });

  test("downloading shows how far along it is, to a screen reader too, and keeps the app usable", () => {
    const html = render({ phase: "downloading", version: "0.7.0", percent: 65 });
    expect(html).toContain("Downloading v0.7.0…");
    expect(html).toContain("The app stays usable");
    expect(html).toContain(">65%<");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="65"');
    expect(html).toContain('aria-valuetext="65%"');
    expect(html).toContain("translateX(-35%)");
  });

  test("downloaded and installing show release notes and lock the relaunch button once installing", () => {
    const downloaded = render({ phase: "downloaded", version: "0.7.0", notes: NOTES });
    expect(downloaded).toContain("Ready to Install");
    expect(downloaded).toContain("Relaunch Now");
    expect(downloaded).toContain("Show updates in app");
    expect(downloaded).not.toContain('disabled=""');

    const installing = render({ phase: "installing", version: "0.7.0", notes: NOTES });
    expect(installing).toContain("Relaunching…");
    expect(installing).toContain('disabled=""');
  });

  test("error, read-only, and idle render their respective prompts", () => {
    const err = render({ phase: "error", version: "0.7.0", message: "HTTP 502" });
    expect(err).toContain("Update Failed");
    expect(err).toContain("HTTP 502");
    expect(err).toContain("Retry");

    const readOnly = render({ phase: "read-only" });
    expect(readOnly).toContain("Move to Applications");
    expect(readOnly).toContain("OK");

    const idle = render({ phase: "idle" });
    expect(idle).toContain("No Update in Progress");
    expect(idle).toContain("You&#x27;re on v0.6.0.");
  });
});

describe("checkForUpdates", () => {
  type Check = NonNullable<EidolonDesktop["updateCheck"]>;

  function appChecking() {
    const updateCheck = vi.fn<Check>();
    vi.stubGlobal("eidolonDesktop", desktopApp({ updateCheck }));
    return updateCheck;
  }

  test("opens the dialog directly when a version or read-only notice is already active", () => {
    const updateCheck = appChecking();
    for (const state of [
      { phase: "available", version: "0.7.0", notes: [] },
      { phase: "read-only" },
    ] as const) {
      setUpdateOpen(false);
      setUpdateState(state);
      checkForUpdates();
      expect(updateOpen()).toBe(true);
    }
    expect(updateCheck).not.toHaveBeenCalled();
  });

  test("toasts loading, then the outcome in its place: the dialog, up to date, or the error", async () => {
    const id = "update-check";
    const loading = vi.spyOn(toast, "loading").mockReturnValue(id);
    const success = vi.spyOn(toast, "success").mockReturnValue(id);
    const error = vi.spyOn(toast, "error").mockReturnValue(id);
    const dismiss = vi.spyOn(toast, "dismiss").mockReturnValue(id);
    const updateCheck = appChecking();
    setUpdateState({ phase: "idle" });

    updateCheck.mockResolvedValue({ outcome: "none" });
    checkForUpdates();
    expect(loading.mock.calls).toEqual([["Checking for updates…", { id }]]);
    await soon(() => expect(success.mock.calls).toEqual([["You're up to date", { id }]]));

    updateCheck.mockResolvedValue({ outcome: "error", message: "offline" });
    checkForUpdates();
    await soon(() => expect(error.mock.calls).toEqual([["Update check failed: offline", { id }]]));
    expect(updateOpen()).toBe(false);

    updateCheck.mockResolvedValue({ outcome: "available", version: "0.7.0" });
    checkForUpdates();
    await soon(() => expect(dismiss.mock.calls).toEqual([[id]]));
    expect(updateOpen()).toBe(true);
  });
});

test("retains the active update phase while the closing dialog animates out across a transition to idle", async () => {
  // Radix keeps a closed dialog's content in the page until its animation ends.
  vi.spyOn(dialog, "Dialog").mockImplementation(({ open, children }) =>
    createElement("div", { "data-open": open }, children),
  );
  vi.stubGlobal("eidolonDesktop", desktopApp());
  setUpdateState({ phase: "available", version: "0.7.0", notes: NOTES });
  setUpdateOpen(true);
  const mounted = await mountApp(createElement(UpdateDialogHost));
  try {
    const page = mounted.container;
    expect(page.innerHTML).toContain('data-open="true"');
    expect(page.textContent).toContain("Update Available");

    // Skip This Version closes the dialog as main goes idle, and a parent renders again meanwhile.
    await mounted.act(() => {
      setUpdateOpen(false);
      setUpdateState({ phase: "idle" });
    });
    await mounted.render(createElement(UpdateDialogHost));
    expect(page.innerHTML).toContain('data-open="false"');
    expect(page.textContent).toContain("Update Available");
    expect(page.textContent).not.toContain("No Update in Progress");

    await mounted.act(() => setUpdateOpen(true));
    expect(page.innerHTML).toContain('data-open="true"');
    expect(page.textContent).toContain("No Update in Progress");
  } finally {
    await mounted.unmount();
  }
});
