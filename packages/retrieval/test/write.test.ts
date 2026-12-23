// The schemas, and the tables written from the golden's rows, are compared with the golden
// (write_golden.ts). The real 3,072-dim vector cache and tables are in write_real.test.ts.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ZVecDataType } from "@zvec/zvec";
import { describe, expect, test } from "vitest";
import {
  listTableNames,
  openTable,
  personaFactsSchema,
  streamChunksSchema,
  writeTable,
  type ZvecTable,
} from "../src/index.ts";
import { CURRENT_FILE, readCurrentBuildId } from "../src/tables.ts";
import { buildOnce, captureLogs, expectVectorsClose, messages } from "./helpers.ts";
import { describeSchema, GOLDEN_DIM, WRITE_GOLDEN } from "./write_golden.ts";

captureLogs();

const FACTS = WRITE_GOLDEN.tables.persona_facts;
const CHUNKS = WRITE_GOLDEN.tables.stream_chunks;
const factsSchema = personaFactsSchema(GOLDEN_DIM);
const chunksSchema = streamChunksSchema(GOLDEN_DIM);

function vectorsOf(rows: readonly Record<string, unknown>[]): Float32Array {
  return Float32Array.from(rows.flatMap((row) => row.vector as number[]));
}

const facts = buildOnce((dir) =>
  writeTable(dir, "persona_facts", FACTS.rows, factsSchema, vectorsOf(FACTS.rows)),
);
// Into a folder it has to create, which the log names without the slash it's given with.
const INDEX = "personas/x/index";
const chunks = buildOnce((dir) =>
  writeTable(
    `${dir}/${INDEX}/`,
    "stream_chunks",
    CHUNKS.rows,
    chunksSchema,
    vectorsOf(CHUNKS.rows),
  ),
);

function persistedSchema(table: ZvecTable): ReturnType<typeof describeSchema> {
  const kindOf = (dt: ZVecDataType): string => {
    if (dt === ZVecDataType.STRING) return "string";
    if (dt === ZVecDataType.INT32) return "int32";
    if (dt === ZVecDataType.BOOL) return "bool";
    return String(dt);
  };
  const vec = table.collection.schema.vector("vector");
  return {
    metadata: {},
    fields: [
      ...table.collection.schema.fields().map((f) => [f.name, kindOf(f.dataType), f.nullable]),
      ["vector", `fixed_size_list<item: float>[${vec.dimension}]`, true, "item", "float", true],
    ],
  };
}

describe.each([
  { name: "persona_facts", golden: FACTS, schema: factsSchema, built: facts, folder: "" },
  { name: "stream_chunks", golden: CHUNKS, schema: chunksSchema, built: chunks, folder: INDEX },
])("$name", ({ name, golden, schema, built, folder }) => {
  test("the schema has the golden's columns, types and nullability", () => {
    expect(describeSchema(schema)).toEqual(
      WRITE_GOLDEN.schemas[name] as ReturnType<typeof describeSchema>,
    );
  });

  test("a write keeps the rows and float32 vectors, and points CURRENT at its build", async () => {
    const dir = join(built.dir, folder);
    const table = (await openTable(dir, name)) as ZvecTable;
    const back = table.readAll({ includeVectors: true });
    expect(persistedSchema(table)).toEqual(describeSchema(schema));
    expect(back.rows).toEqual(golden.read_back);
    expectVectorsClose(back.vectors, vectorsOf(golden.rows));

    const buildId = readCurrentBuildId(dir, name) as string;
    expect(buildId).toBeTruthy();
    expect(readdirSync(join(dir, `${name}.zvec`)).sort()).toEqual([CURRENT_FILE, buildId].sort());
    expect(messages(built.logs, "INFO")).toEqual([
      `Wrote ${golden.rows.length} rows to ${dir}/${name}.zvec`,
      `Built HNSW and FTS indexes for ${name}`,
    ]);
  });
});

test("the FTS index finds rows by their jieba tokens, case kept", async () => {
  const table = (await openTable(facts.dir, "persona_facts")) as ZvecTable;
  const ids = async (q: string) => {
    const docs = await table.collection.query({
      fieldName: "tokens",
      fts: { matchString: q },
      topk: 10,
      outputFields: ["id"],
    });
    return docs.map((d) => String(d.fields.id)).sort();
  };
  expect(await ids("坚果")).toEqual(["f0", "f1"]);
  expect(await ids("BV1x")).toEqual(["f2"]);
  expect(await ids("bv1x")).toEqual([]);
});

test("a rewrite swaps CURRENT to a new build, prunes the old one, and leaves legacy .lance tables and __manifest alone", async () => {
  const dir = facts.copy();
  const legacyFiles = [
    ["persona_facts.lance", "data.lance", "legacy-facts-bytes"],
    ["stream_chunks.lance", "data.lance", "legacy-streams-bytes"],
    ["__manifest", "1.manifest", "legacy-manifest-bytes"],
  ] as const;
  for (const [folder, file, content] of legacyFiles) {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, file), content, "utf8");
  }
  const first = (await openTable(dir, "persona_facts")) as ZvecTable;

  // Null reads back as null; the golden's f1 has "" and 0 there.
  const rows = [{ ...FACTS.rows[0], date: null, floor: null }];
  await writeTable(dir, "persona_facts", rows, factsSchema, vectorsOf(rows));

  const second = (await openTable(dir, "persona_facts")) as ZvecTable;
  expect(second.buildId).not.toBe(first.buildId);
  expect(first.isClosed).toBe(true);
  expect(readdirSync(join(dir, "persona_facts.zvec")).sort()).toEqual(
    [CURRENT_FILE, second.buildId].sort(),
  );
  expect(second.readAll().rows).toEqual([{ ...FACTS.read_back[0], date: null, floor: null }]);
  expect(await listTableNames(dir)).toEqual(["persona_facts"]);
  for (const [folder, file, content] of legacyFiles) {
    expect(readFileSync(join(dir, folder, file), "utf8")).toBe(content);
  }
});

describe("a write that can't complete leaves the old table in place", () => {
  const one = (patch: Record<string, unknown>) => [{ ...FACTS.rows[0], ...patch }];
  const vectors = vectorsOf(one({}));

  /** `write` rejects with `error` over a finished table, which stays as it was. */
  async function expectUntouched(
    write: (dir: string) => Promise<void>,
    error: RegExp | string,
  ): Promise<void> {
    const dir = facts.copy();
    const root = join(dir, "persona_facts.zvec");
    const buildId = readCurrentBuildId(dir, "persona_facts") as string;
    await expect(write(dir)).rejects.toThrow(error);
    expect(readdirSync(root).sort()).toEqual([CURRENT_FILE, buildId].sort());
    expect(readCurrentBuildId(dir, "persona_facts")).toBe(buildId);
    const table = (await openTable(dir, "persona_facts")) as ZvecTable;
    expect(await table.countRows()).toBe(FACTS.rows.length);
  }

  const cases: [string, Record<string, unknown>[], Float32Array, RegExp][] = [
    ["a missing column", one({ text: undefined }), vectors, /has no text/],
    ["a number in a string column", one({ source: 7 }), vectors, /source is 7, not Utf8/],
    ["a string in int32", one({ floor: "3" }), vectors, /floor is '3', not Int32/],
    ["int32 overflow", one({ floor: 2 ** 31 }), vectors, /floor is 2147483648/],
    ["too few vector values", one({}), new Float32Array(3), /3 vector values for 1 rows of 4/],
  ];
  test.each(cases)("%s", async (_label, rows, values, error) => {
    await expectUntouched(
      (dir) => writeTable(dir, "persona_facts", rows, factsSchema, values),
      error,
    );
  });

  test("an aborted signal", async () => {
    const signal = AbortSignal.abort(new DOMException("stop", "AbortError"));
    await expectUntouched(
      (dir) => writeTable(dir, "persona_facts", one({}), factsSchema, vectors, { signal }),
      "stop",
    );
  });

  test("a signal aborted during Zvec optimize cleans up the partial build and keeps CURRENT", async () => {
    const controller = new AbortController();
    await expectUntouched((dir) => {
      const pending = writeTable(dir, "persona_facts", one({}), factsSchema, vectors, {
        signal: controller.signal,
      });
      // `writeTable` runs synchronously into `await col.optimize()`, so aborting now cancels post-open.
      expect(readdirSync(join(dir, "persona_facts.zvec")).length).toBe(3);
      controller.abort(new DOMException("stop-after-open", "AbortError"));
      return pending;
    }, "stop-after-open");
  });

  test("a bool column refuses a number", async () => {
    const dir = facts.copy();
    const rows = [{ ...CHUNKS.rows[0], refined: 1 }];
    const write = writeTable(dir, "stream_chunks", rows, chunksSchema, vectorsOf(rows));
    await expect(write).rejects.toThrow(/refined is 1, not Bool/);
    expect(await openTable(dir, "stream_chunks")).toBeNull();
  });
});
