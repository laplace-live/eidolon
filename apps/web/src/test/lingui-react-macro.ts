// `@lingui/react/macro` in the tests, as lingui-core-macro.ts is `@lingui/core/macro`.
import { type Descriptor, t } from "./lingui-core-macro";

const translate = (descriptor: unknown): string =>
  typeof descriptor === "string" ? descriptor : t(descriptor as Descriptor);

export function useLingui() {
  return { t, i18n: { _: translate, locale: "en" } };
}

export function Trans({ children }: { readonly children?: unknown }) {
  return children;
}
