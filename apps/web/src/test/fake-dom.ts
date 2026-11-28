// Minimal Node DOM container for driving React 19 `createRoot` + `act` in Vitest tests without
// pulling a browser or jsdom dependency into `apps/web`.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";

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
  class FakeIFrameElement {}
  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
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
  const zeroRect = () => new FakeDOMRect();
  const computedStyle = () => ({
    flexGrow: "0",
    flexBasis: "0px",
    fontSize: "16px",
    getPropertyValue: () => "",
  });

  const walkOrder = (root: FakeNode): FakeNode[] => [root, ...root.childNodes.flatMap(walkOrder)];
  const topRoot = (start: FakeNode): FakeNode => {
    let cur = start;
    while (cur.parentNode !== null) cur = cur.parentNode;
    return cur;
  };

  const makeElement = (tag: string): FakeNode => {
    const children: FakeNode[] = [];
    const attrs = new Map<string, string>();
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
      clientWidth: 0,
      clientHeight: 0,
      clientLeft: 0,
      clientTop: 0,
      scrollLeft: 0,
      scrollTop: 0,
      offsetWidth: 0,
      offsetHeight: 0,
      offsetLeft: 0,
      offsetTop: 0,
      style: { setProperty() {}, removeProperty() {} },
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
      getBoundingClientRect: zeroRect,
      closest: () => null,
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
    FakeIFrameElement,
    FakeDOMRect,
    FakeResizeObserver,
    computedStyle,
  };
}

export interface MountedRoot {
  readonly container: { readonly textContent: string; readonly innerHTML: string };
  readonly act: (fn: () => void | Promise<void>) => Promise<void>;
  readonly render: (node: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
}

/** Mounts React 19 in Node for boundary/effect tests; call `unmount()` in `afterEach`. */
export async function mountFakeDom(initial: ReactNode): Promise<MountedRoot> {
  const dom = createFakeDom();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Node", dom.FakeDomNode);
  vi.stubGlobal("HTMLElement", dom.FakeHTMLElement);
  vi.stubGlobal("HTMLIFrameElement", dom.FakeIFrameElement);
  vi.stubGlobal("DOMRect", dom.FakeDOMRect);
  vi.stubGlobal("ResizeObserver", dom.FakeResizeObserver);
  vi.stubGlobal("getComputedStyle", dom.computedStyle);
  vi.stubGlobal("window", dom.win);
  vi.stubGlobal("document", dom.doc);

  let root: Root | null = createRoot(dom.container as unknown as Element, {
    onCaughtError: () => {},
  });

  await act(async () => {
    root?.render(createElement("div", null, initial));
  });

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
        await act(async () => current.unmount());
      }
      vi.unstubAllGlobals();
    },
  };
}
