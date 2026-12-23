// AccountDialog client-side validation for required API Base URLs on custom endpoints.
import { createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import * as command from "@/components/ui/command";
import type { AccountView } from "@/lib/api";
import * as api from "@/lib/api";
import { type MountedApp, mountApp } from "@/test/app";
import { showDialogs, showSelects } from "@/test/parts";
import { account } from "@/test/settings";
import { AccountDialog } from "./account-dialog";

const compatible = (source: AccountView["baseUrl"]["source"]) =>
  account("openai-compatible", "openai-compatible", {
    name: "OpenAI-compatible Server",
    saved: true,
    baseUrl: { value: "http://127.0.0.1:8000/v1", source },
  });

describe("AccountDialog required API Base validation", () => {
  let call: MockInstance<typeof api.call>;
  let saved: MockInstance<typeof toast.success>;
  let page: MountedApp;
  const onClose = vi.fn();

  beforeEach(() => {
    showDialogs();
    showSelects();
    // The provider list, which shows until the account is read, asks for more DOM than the fake has.
    vi.spyOn(command, "Command").mockReturnValue(createElement("div"));
    call = vi.spyOn(api, "call");
    saved = vi.spyOn(toast, "success").mockReturnValue(1);
  });

  afterEach(async () => {
    await page.unmount();
    onClose.mockClear();
    vi.restoreAllMocks();
  });

  async function edit(edited: AccountView): Promise<void> {
    call.mockResolvedValue(edited);
    page = await mountApp(createElement(AccountDialog, { open: true, account: edited, onClose }));
  }

  test("refuses saving an emptied required API Base without an inherited base and submits once filled", async () => {
    await edit(compatible("account"));
    const base = () => page.find("input", { type: "url" }).props["aria-invalid"];
    await page.type({ type: "url" }, "   ");
    await page.submit();
    expect(call).not.toHaveBeenCalled();
    expect(page.container.textContent).toContain("Required.");
    expect(base()).toBe(true);

    await page.type({ type: "url" }, " http://127.0.0.1:9000/v1 ");
    expect(page.container.textContent).not.toContain("Required.");
    expect(base()).toBe(false);
    await page.submit();
    expect(call.mock.calls[0]).toEqual([
      "PUT /api/local/accounts/:id",
      {
        params: { id: "openai-compatible" },
        body: { name: "OpenAI-compatible Server", baseUrl: "http://127.0.0.1:9000/v1" },
      },
    ]);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("allows saving without a typed base when the provider inherits one from the environment", async () => {
    await edit(compatible("env"));
    await page.submit();
    expect(page.container.textContent).not.toContain("Required.");
    expect(call.mock.calls[0]).toEqual([
      "PUT /api/local/accounts/:id",
      { params: { id: "openai-compatible" }, body: { name: "OpenAI-compatible Server" } },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
