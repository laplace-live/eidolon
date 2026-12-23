// Minimal Node DOM container for driving React 19 `createRoot` + `act` in Vitest tests without
// pulling a browser or jsdom dependency into `apps/web`.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// A test's own fake clock would never let a page's last notices through.
const realSetTimeout = globalThis.setTimeout;
/** Past the timer TanStack Query batches its notices with. */
const noticed = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));

interface FakeNode {
  readonly nodeType: number;
  readonly tagName?: string;
  readonly childNodes: FakeNode[];
  readonly attrs: Map<string, string>;
  parentNode: FakeNode | null;
  nodeValue: string;
  data?: string;
  textContent: string;
  innerHTML: string;
  outerHTML: string;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const walkOrder = (root: FakeNode): FakeNode[] => [root, ...root.childNodes.flatMap(walkOrder)];

function createFakeDom() {
  function FakeDomNode() {}
  Object.assign(FakeDomNode, {
    DOCUMENT_POSITION_DISCONNECTED: 1,
    DOCUMENT_POSITION_PRECEDING: 2,
    DOCUMENT_POSITION_FOLLOWING: 4,
    DOCUMENT_POSITION_CONTAINS: 8,
    DOCUMENT_POSITION_CONTAINED_BY: 16,
  });
  function FakeHTMLElement() {}
  Object.setPrototypeOf(FakeHTMLElement.prototype, FakeDomNode.prototype);
  class FakeFormElement {}
  class FakeIFrameElement {}
  class FakeResizeObserver {
    private readonly callback: (entries: unknown[]) => void;
    private readonly targets = new Set<unknown>();
    constructor(callback: (entries: unknown[]) => void) {
      this.callback = callback;
    }
    observe(target: { getBoundingClientRect?: () => FakeDOMRect }) {
      this.targets.add(target);
      queueMicrotask(() => {
        if (!this.targets.has(target)) return;
        const rect = target.getBoundingClientRect?.() ?? new FakeDOMRect(0, 0, 1024, 768);
        this.callback([
          {
            target,
            contentRect: rect,
            borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
            contentBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          },
        ]);
      });
    }
    unobserve(target: unknown) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  class FakeDOMRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x;
      this.y = y;
      this.width = width;
      this.height = height;
      this.top = y;
      this.left = x;
      this.right = x + width;
      this.bottom = y + height;
    }
    toJSON() {
      return {};
    }
  }
  const defaultRect = () => new FakeDOMRect(0, 0, 1024, 768);
  const computedStyle = (el?: {
    style?: { flexGrow?: string; flexBasis?: string; getPropertyValue?: (name: string) => string };
  }) => ({
    flexGrow: el?.style?.flexGrow || "0",
    flexBasis: el?.style?.flexBasis || "0px",
    fontSize: "16px",
    getPropertyValue: (name: string) => el?.style?.getPropertyValue?.(name) ?? "",
  });

  const topRoot = (start: FakeNode): FakeNode => {
    let cur = start;
    while (cur.parentNode !== null) cur = cur.parentNode;
    return cur;
  };

  const makeElement = (tag: string): FakeNode => {
    const children: FakeNode[] = [];
    const attrs = new Map<string, string>();
    const styles = new Map<string, string>();
    const syncStyleAttr = () => {
      if (styles.size === 0) attrs.delete("style");
      else {
        attrs.set("style", [...styles.entries()].map(([k, v]) => `${k}: ${v}`).join("; "));
      }
    };
    const toKebab = (prop: string) =>
      prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    const style = new Proxy(
      {
        setProperty(name: string, value: string | null) {
          if (value === null || value === "") styles.delete(name);
          else styles.set(name, String(value));
          syncStyleAttr();
        },
        removeProperty(name: string) {
          const prev = styles.get(name) ?? "";
          styles.delete(name);
          syncStyleAttr();
          return prev;
        },
        getPropertyValue(name: string) {
          return styles.get(name) ?? "";
        },
      },
      {
        get(target, prop, receiver) {
          if (typeof prop === "string" && !(prop in target)) {
            return styles.get(toKebab(prop)) ?? "";
          }
          return Reflect.get(target, prop, receiver);
        },
        set(target, prop, value, receiver) {
          if (typeof prop === "string" && !(prop in target)) {
            const name = toKebab(prop);
            if (value === null || value === undefined || value === "") styles.delete(name);
            else styles.set(name, String(value));
            syncStyleAttr();
            return true;
          }
          return Reflect.set(target, prop, value, receiver);
        },
      },
    );
    const node: FakeNode & Record<string, unknown> = {
      nodeType: 1,
      nodeName: tag,
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      childNodes: children,
      get children() {
        return children.filter((c) => c.nodeType === 1);
      },
      attrs,
      parentNode: null,
      isConnected: true,
      get clientWidth() {
        return attrs.has("data-separator") || attrs.get("role") === "separator"
          ? 0
          : attrs.has("data-panel")
            ? 512
            : 1024;
      },
      clientHeight: 768,
      clientLeft: 0,
      clientTop: 0,
      scrollLeft: 0,
      scrollTop: 0,
      get offsetWidth() {
        return attrs.has("data-separator") || attrs.get("role") === "separator"
          ? 0
          : attrs.has("data-panel")
            ? 512
            : 1024;
      },
      offsetHeight: 768,
      offsetLeft: 0,
      offsetTop: 0,
      style,
      nodeValue: "",
      set id(value: string) {
        if (value) attrs.set("id", String(value));
        else attrs.delete("id");
      },
      get id() {
        return attrs.get("id") ?? "";
      },
      set className(value: string) {
        attrs.set("class", value);
      },
      get className() {
        return attrs.get("class") ?? "";
      },
      set textContent(value: string) {
        children.length = 0;
        if (value) children.push(doc.createTextNode(String(value)));
      },
      get textContent() {
        return children.map((c) => c.textContent).join("");
      },
      get innerHTML() {
        return children.map((c) => c.outerHTML).join("");
      },
      set innerHTML(_value: string) {
        children.length = 0;
      },
      get outerHTML() {
        const attrText = [...attrs.entries()].map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join("");
        return `<${tag}${attrText}>${node.innerHTML}</${tag}>`;
      },
      appendChild(child: FakeNode) {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      insertBefore(child: FakeNode, ref: FakeNode | null) {
        child.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      removeChild(child: FakeNode) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener() {},
      removeEventListener() {},
      getAttribute(name: string) {
        return attrs.get(name) ?? null;
      },
      hasAttribute(name: string) {
        return attrs.has(name);
      },
      setAttribute(name: string, value: string) {
        attrs.set(name, String(value));
      },
      removeAttribute(name: string) {
        attrs.delete(name);
      },
      getBoundingClientRect: () =>
        attrs.has("data-separator") || attrs.get("role") === "separator"
          ? new FakeDOMRect(0, 0, 0, 768)
          : attrs.has("data-panel")
            ? new FakeDOMRect(0, 0, 512, 768)
            : defaultRect(),
      closest: () => null,
      focus() {},
      contains(other: unknown) {
        let cur = other as FakeNode | null | undefined;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      compareDocumentPosition(other: FakeNode) {
        if (other === node) return 0;
        const r = topRoot(node);
        if (topRoot(other) !== r) return 1;
        const order = walkOrder(r);
        return order.indexOf(other) < order.indexOf(node) ? 2 : 4;
      },
    };
    Object.setPrototypeOf(node, FakeHTMLElement.prototype);
    return node;
  };

  const doc = {
    createElement: (tag: string) => makeElement(tag),
    createElementNS: (_ns: string, tag: string) => makeElement(tag),
    createTextNode: (text: string): FakeNode => {
      let value = String(text);
      return {
        nodeType: 3,
        attrs: new Map(),
        get nodeValue() {
          return value;
        },
        set nodeValue(next: string) {
          value = String(next);
        },
        get data() {
          return value;
        },
        set data(next: string) {
          value = String(next);
        },
        childNodes: [],
        parentNode: null,
        get textContent() {
          return value;
        },
        set textContent(next: string) {
          value = String(next);
        },
        get innerHTML() {
          return escapeHtml(value);
        },
        set innerHTML(next: string) {
          value = String(next);
        },
        get outerHTML() {
          return escapeHtml(value);
        },
        set outerHTML(next: string) {
          value = String(next);
        },
      };
    },
    createComment: (text: string): FakeNode => ({
      nodeType: 8,
      attrs: new Map(),
      nodeValue: String(text),
      data: String(text),
      childNodes: [],
      parentNode: null,
      textContent: "",
      innerHTML: "",
      outerHTML: "",
    }),
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    head: null as unknown as FakeNode,
    body: null as unknown as FakeNode,
    documentElement: null as unknown as FakeNode,
    defaultView: null as unknown,
    activeElement: null,
  };
  doc.head = makeElement("head");
  doc.body = makeElement("body");
  doc.documentElement = makeElement("html");
  const win = {
    event: undefined,
    document: doc,
    navigator: {},
    Node: FakeDomNode,
    HTMLElement: FakeHTMLElement,
    HTMLFormElement: FakeFormElement,
    HTMLIFrameElement: FakeIFrameElement,
    DOMRect: FakeDOMRect,
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: computedStyle,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.defaultView = win;

  return {
    container: makeElement("div"),
    doc,
    win,
    FakeDomNode,
    FakeHTMLElement,
    FakeFormElement,
    FakeIFrameElement,
    FakeDOMRect,
    FakeResizeObserver,
    computedStyle,
  };
}

/** An element of a mounted tree, with the props React gave it, its handlers among them. */
export interface FakeElement {
  readonly text: string;
  readonly html: string;
  readonly props: Readonly<Record<string, unknown>>;
}

/** What tells an element from others of its tag: its text or `aria-label`, or props it has. */
export type Match = string | Readonly<Record<string, unknown>>;

export interface MountedRoot {
  readonly container: { readonly textContent: string; readonly innerHTML: string };
  readonly act: (fn: () => void | Promise<void>) => Promise<void>;
  readonly render: (node: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
  /** In document order. */
  readonly findAll: (tag: string, match?: Match) => FakeElement[];
  /** The first match, or an error with the markup it isn't in. */
  readonly find: (tag: string, match?: Match) => FakeElement;
  /** Presses a button that is enabled. As `type` and `submit`, it lets what that starts settle. */
  readonly click: (match: Match) => Promise<void>;
  readonly type: (match: Match, value: string) => Promise<void>;
  readonly submit: () => Promise<void>;
}

/** React keeps an element's props on its node, under a key that ends in a random suffix. */
function propsOf(node: FakeNode): Readonly<Record<string, unknown>> {
  const key = Object.keys(node).find((name) => name.startsWith("__reactProps$"));
  return key === undefined
    ? {}
    : (node as unknown as Record<string, Record<string, unknown>>)[key]!;
}

function matches(element: FakeElement, match: Match): boolean {
  return typeof match === "string"
    ? element.text.trim() === match || element.props["aria-label"] === match
    : Object.entries(match).every(([name, value]) => element.props[name] === value);
}

/** Mounts React 19 in Node for boundary/effect tests; call `unmount()` in `afterEach`. */
export async function mountFakeDom(initial: ReactNode): Promise<MountedRoot> {
  const dom = createFakeDom();
  const globals: Record<string, unknown> = {
    IS_REACT_ACT_ENVIRONMENT: true,
    Node: dom.FakeDomNode,
    HTMLElement: dom.FakeHTMLElement,
    HTMLFormElement: dom.FakeFormElement,
    HTMLIFrameElement: dom.FakeIFrameElement,
    DOMRect: dom.FakeDOMRect,
    ResizeObserver: dom.FakeResizeObserver,
    getComputedStyle: dom.computedStyle,
    matchMedia: dom.win.matchMedia,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: clearTimeout,
    window: dom.win,
    document: dom.doc,
  };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(globals)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  let root: Root | null = createRoot(dom.container as unknown as Element, {
    onCaughtError: () => {},
  });

  await act(async () => {
    root?.render(createElement("div", null, initial));
  });

  const findAll = (tag: string, match: Match = {}): FakeElement[] =>
    walkOrder(dom.container)
      .filter((node) => node.tagName === tag.toUpperCase())
      .map((node) => ({ text: node.textContent, html: node.outerHTML, props: propsOf(node) }))
      .filter((element) => matches(element, match));
  const find = (tag: string, match?: Match): FakeElement => {
    const found = findAll(tag, match)[0];
    if (found !== undefined) return found;
    throw new Error(`no <${tag}> matches ${JSON.stringify(match)} in ${dom.container.innerHTML}`);
  };
  const fire = async (element: FakeElement, handler: string, target: object = {}) => {
    const run = element.props[handler];
    if (typeof run !== "function") throw new Error(`no ${handler} on ${element.html}`);
    await act(async () => {
      run({ target, preventDefault() {}, stopPropagation() {}, isPropagationStopped: () => false });
      await noticed();
    });
  };

  return {
    container: dom.container,
    act: async (fn: () => void | Promise<void>) => {
      await act(async () => {
        await fn();
      });
    },
    render: async (next: ReactNode) => {
      await act(async () => {
        root?.render(createElement("div", null, next));
      });
    },
    unmount: async () => {
      if (root !== null) {
        const current = root;
        root = null;
        await act(async () => {
          // While there is still a window to update.
          await noticed();
          current.unmount();
        });
      }
      for (const [key, desc] of previous) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
    findAll,
    find,
    click: async (match) => {
      const button = find("button", match);
      if (button.props.disabled === true) throw new Error(`disabled: ${button.html}`);
      await fire(button, "onClick");
    },
    type: (match, value) => fire(find("input", match), "onChange", { value }),
    submit: () => fire(find("form"), "onSubmit"),
  };
}
