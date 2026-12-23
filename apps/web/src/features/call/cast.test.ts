// A call hung up while her model list loads fetches nothing more: its file can be 200 MiB.
import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import * as api from "@/lib/api";
import { castMember, MODEL } from "@/test/call";
import { soon } from "@/test/soon";
import { loadCastModel } from "./cast";

test("a call hung up while her model list loads never fetches the model's file", async () => {
  const list = Promise.withResolvers<unknown>();
  const listed = vi.spyOn(api, "call").mockReturnValue(list.promise as never);
  const file = vi.spyOn(api, "bytes").mockResolvedValue(new ArrayBuffer(0));
  const hangUp = new AbortController();
  const loading = loadCastModel(
    new QueryClient(),
    castMember("milky-green", "明前奶绿", "奶绿", MODEL),
    {} as HTMLCanvasElement,
    hangUp.signal,
  );
  await soon(() => expect(listed).toHaveBeenCalledOnce());
  hangUp.abort();
  list.resolve({ active: MODEL.id, models: [MODEL] });
  await expect(loading).rejects.toThrow();
  expect(listed.mock.calls.map(([route]) => route)).toEqual(["GET /api/local/personas/:id/models"]);
  expect(file).not.toHaveBeenCalled();
});
