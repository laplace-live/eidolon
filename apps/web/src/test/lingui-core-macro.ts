// Lingui's macros compile at build time and throw when run, and the tests run without that
// transform: vitest.config.ts resolves `@lingui/core/macro` to these stubs, which give the English
// source text, placeholders filled.
type Values = Readonly<Record<string, unknown>>;
export interface Descriptor {
  readonly id?: string;
  readonly message?: string;
  readonly context?: string;
  readonly values?: Values;
}

const isTemplate = (value: unknown): value is TemplateStringsArray =>
  Array.isArray(value) && "raw" in value;

function joined(strings: TemplateStringsArray, values: readonly unknown[]): string {
  return strings.reduce(
    (out, chunk, i) => out + chunk + (i < values.length ? String(values[i]) : ""),
    "",
  );
}

function filled(message: string, values: Values | undefined): string {
  return message.replace(/\{(\w+)\}/g, (whole, name: string) =>
    values !== undefined && name in values ? String(values[name]) : whole,
  );
}

export function t(first: TemplateStringsArray | Descriptor, ...values: unknown[]): string {
  return isTemplate(first) ? joined(first, values) : filled(first.message ?? "", first.values);
}

export function msg(first: TemplateStringsArray | Descriptor, ...values: unknown[]): Descriptor {
  const message = isTemplate(first) ? joined(first, values) : (first.message ?? "");
  return isTemplate(first) ? { id: message, message } : { ...first, id: message };
}

export function ph(placeholder: Values): unknown {
  return Object.values(placeholder)[0];
}

export function plural(
  value: unknown,
  forms: { readonly one?: string; readonly other: string },
): string {
  const count = Number(value);
  const form = count === 1 && forms.one !== undefined ? forms.one : forms.other;
  return form.replaceAll("#", new Intl.NumberFormat("en").format(count));
}
