import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseRecallRequest, RecallRequestError } from "../src/index.ts";

interface RequestCase {
  args: Record<string, unknown>;
  ok?: Record<string, unknown>;
  error?: string;
}

// Each `args` with what validating it yields: the request, or the error text pydantic 2.13 gives.
const cases = JSON.parse(
  readFileSync(new URL("./fixtures/recall_requests.json", import.meta.url), "utf8"),
) as RequestCase[];

describe("parseRecallRequest matches pydantic", () => {
  for (const c of cases) {
    test(JSON.stringify(c.args), () => {
      if (c.ok !== undefined) {
        expect(parseRecallRequest(c.args)).toEqual(c.ok as never);
        return;
      }
      let thrown: unknown;
      try {
        parseRecallRequest(c.args);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(RecallRequestError);
      expect((thrown as Error).message).toBe(c.error as string);
    });
  }

  test("a query's limit counts code points", () => {
    const asking = (query: string) => ({ query, mode: "overview", period: "latest" });
    expect(parseRecallRequest(asking("😀".repeat(2000))).query).toBe("😀".repeat(2000));
    expect(() => parseRecallRequest(asking("😀".repeat(2001)))).toThrow(
      "String should have at most 2000 characters [type=string_too_long, ",
    );
  });

  test("a non-object is a model_type error", () => {
    expect(() => parseRecallRequest(null)).toThrow(
      "1 validation error for RecallRequest\n" +
        "  Input should be a valid dictionary or instance of RecallRequest " +
        "[type=model_type, input_value=None, input_type=NoneType]\n" +
        "    For further information visit https://errors.pydantic.dev/2.13/v/model_type",
    );
  });
});
