import { WidgetType, type EditorView } from "@codemirror/view";

import { hasPreedit } from "../composition/history";
import { editorReadOnly } from "../presentation";
import { resolveRelativePath, type DocumentResources } from "./links";

export class TextWidget extends WidgetType {
  readonly text: string;
  readonly className: string;

  constructor(text: string, className = "") {
    super();
    this.text = text;
    this.className = className;
  }

  override eq(other: TextWidget): boolean {
    return this.text === other.text && this.className === other.className;
  }

  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = this.className;
    element.textContent = this.text;
    return element;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export class TaskWidget extends WidgetType {
  readonly checked: boolean;
  readonly readOnly: boolean;

  constructor(checked: boolean, readOnly: boolean) {
    super();
    this.checked = checked;
    this.readOnly = readOnly;
  }

  override eq(other: TaskWidget): boolean {
    return this.checked === other.checked && this.readOnly === other.readOnly;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = this.checked ? "cm-md-task-box cm-md-task-checked" : "cm-md-task-box";
    box.setAttribute("aria-label", this.checked ? "已完成" : "未完成");
    box.textContent = this.checked ? "✓" : "";
    if (this.readOnly) {
      box.setAttribute("role", "img");
      return box;
    }
    box.tabIndex = 0;
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    const toggle = (event: Event) => {
      event.preventDefault();
      if (editorReadOnly(view.state) || hasPreedit(view) || !box.isConnected) return;
      // The widget may have moved after a change. Resolve its current position.
      const from = view.posAtDOM(box);
      if (!/^\[[ xX]\]$/.test(view.state.sliceDoc(from, from + 3))) return;
      view.dispatch({
        changes: { from: from + 1, to: from + 2, insert: this.checked ? " " : "x" },
        userEvent: "input.toggle",
      });
    };
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", toggle);
    box.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") toggle(event);
    });
    return box;
  }
}

const rasterData = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i;

export class ImageWidget extends WidgetType {
  readonly alt: string;
  readonly url: string;
  readonly path: string | null;
  readonly readImage: DocumentResources["readImage"];
  readonly revision: number;

  constructor(alt: string, url: string, documentId: string, resources: DocumentResources) {
    super();
    this.alt = alt;
    this.url = url;
    this.path = resolveRelativePath(documentId, url);
    this.readImage = resources.readImage;
    this.revision = this.path ? (resources.imageRevision?.(this.path) ?? 0) : 0;
  }

  override eq(other: ImageWidget): boolean {
    return (
      this.alt === other.alt &&
      this.url === other.url &&
      this.path === other.path &&
      this.revision === other.revision
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const element = document.createElement("span");
    element.className = "cm-md-image cm-md-image-label";
    element.textContent = "▧ " + (this.alt || "图片");
    const display = (data: string | null) => {
      if (!element.isConnected || !data || !rasterData.test(data)) return;
      const image = document.createElement("img");
      image.alt = this.alt;
      image.addEventListener("load", () => {
        if (!element.isConnected) return;
        element.replaceChildren(image);
        view.requestMeasure();
      });
      image.src = data;
    };
    if (this.url.startsWith("data:")) {
      queueMicrotask(() => display(this.url));
    } else {
      element.title = this.url;
      if (this.path && this.readImage && /\.(?:webp|gif|jpe?g|png)$/i.test(this.path)) {
        void this.readImage(this.path, () => element.isConnected).then(display, () => {});
      }
    }
    return element;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}
