import {
  HStack,
  isViewportTUI,
  matchesKey,
  truncateToWidth,
  type Component,
  type TUI,
  type ViewportTUI,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { FrameClient } from "./frame-client.ts";
import type { LiveSnapshot } from "./collector.ts";

type DockHost = ViewportTUI & { getFocusedComponent(): Component | null };

export const MIN_COLUMNS = 100;
export const PANEL_COLUMNS = 36;
const VIEW_COUNT = 2;
const visible = (v: { width: number; height: number }) =>
  v.width >= MIN_COLUMNS && v.height >= 28;

function component(value: unknown): value is Component {
  return (
    !!value &&
    typeof value === "object" &&
    typeof Reflect.get(value, "render") === "function" &&
    typeof Reflect.get(value, "invalidate") === "function"
  );
}

// The only private Pi access in the prototype. There is no public root getter.
// Never guess/rebuild the chat tree: preserve and wrap the exact existing root.
export function currentRoot(tui: TUI): Component | undefined {
  const root: unknown = Reflect.get(tui, "layoutRoot");
  return component(root) ? root : undefined;
}

export function splitRoot(
  base: Component,
  panel: Component,
  divider: Component,
): Component {
  return new HStack([
    { component: base, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    { component: divider, basis: 1, shrink: 0, visible },
    { component: panel, basis: PANEL_COLUMNS, shrink: 0, visible },
  ]);
}

export class MapDock {
  private readonly base: Component;
  private readonly root: Component;
  private readonly panel: MapPanel;
  private readonly host: DockHost;
  private readonly previousFocus: Component | null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(
    tui: TUI,
    theme: Theme,
    binary: string,
    source: () => LiveSnapshot,
  ) {
    if (!isViewportTUI(tui) || tui.mode !== "fullscreen") {
      throw new Error(
        "Activity map requires Pi fullscreen mode (--tui-mode fullscreen)",
      );
    }
    const base = currentRoot(tui);
    if (
      !base ||
      typeof Reflect.get(tui, "getFocusedComponent") !== "function"
    ) {
      throw new Error(
        "This Pi version does not expose a compatible fullscreen layout root/focus API",
      );
    }
    const host = tui as DockHost;
    this.base = base;
    this.host = host;
    this.previousFocus = host.getFocusedComponent();
    this.panel = new MapPanel(
      tui,
      theme,
      binary,
      () => this.focusEditor(),
      () => this.dispose(),
      source,
    );
    const divider: Component = {
      invalidate() {},
      render: () =>
        Array.from({ length: tui.terminal.rows }, () =>
          theme.fg("borderMuted", "│"),
        ),
    };
    this.root = splitRoot(base, this.panel, divider);
    tui.setLayoutRoot(this.root);
    this.timer = setInterval(() => {
      // Pi can replace the renderer on /settings mode changes. Do not reapply
      // our root over a new owner, nor restore an old root into a new mode.
      if (tui.mode !== "fullscreen" || currentRoot(tui) !== this.root)
        this.dispose();
      else if (
        visible({ width: tui.terminal.columns, height: tui.terminal.rows })
      )
        this.panel.tick();
      else if (host.getFocusedComponent() === this.panel) this.focusEditor();
    }, 33);
    this.timer.unref();
    tui.requestRender();
  }

  get active(): boolean {
    return !this.closed;
  }

  toggleFocus(): void {
    if (
      this.closed ||
      !visible({
        width: this.host.terminal.columns,
        height: this.host.terminal.rows,
      })
    )
      return;
    if (this.host.getFocusedComponent() === this.panel) this.focusEditor();
    else this.host.setFocus(this.panel);
    this.host.requestRender();
  }

  private focusEditor(): void {
    this.host.setFocus(this.previousFocus);
    this.host.requestRender();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.panel.dispose();
    if (this.host.getFocusedComponent() === this.panel) this.focusEditor();
    if (currentRoot(this.host) === this.root)
      this.host.setLayoutRoot(this.base);
    this.host.requestRender();
  }
}

class MapPanel implements Component {
  focused = false;
  capturesViewportInput = true;
  private readonly client: FrameClient;
  private width = PANEL_COLUMNS;
  private height = 0;
  private dirty = true;
  private tab = 0;
  private node: number | null = null;
  private scroll = 0;
  private disposed = false;

  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly back: () => void;
  private readonly close: () => void;
  private readonly source: () => LiveSnapshot;

  constructor(
    tui: TUI,
    theme: Theme,
    binary: string,
    back: () => void,
    close: () => void,
    source: () => LiveSnapshot,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.back = back;
    this.close = close;
    this.source = source;
    this.client = new FrameClient(binary, () => {
      if (!this.disposed) this.tui.requestRender();
    });
  }

  tick(): void {
    if (!this.client.error) {
      this.dirty = true;
      this.tui.requestRender();
    }
  }

  invalidate(): void {} // Frames own their styling; don't turn invalidation into a request loop.

  render(width: number): string[] {
    const height = this.tui.terminal.rows;
    if (this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      this.dirty = true;
    }
    if (this.dirty) {
      this.dirty = false;
      this.client.request({
        width,
        height,
        tab: this.tab,
        node: this.node,
        scroll: this.scroll,
        session: this.source(),
      });
    }
    const frame = this.client.frame;
    let lines: string[];
    if (this.client.error) {
      lines = (this.client.error.match(/.{1,32}/gu) ?? []).map((line) =>
        this.theme.fg("error", line),
      );
    } else if (frame?.width === width && frame.height === height) {
      lines = [...frame.lines];
    } else {
      lines = [
        this.theme.fg("accent", " ACTIVITY MAP · LIVE"),
        " Waiting for offscreen Rust frame…",
      ];
    }
    return Array.from({ length: height }, (_, y) =>
      truncateToWidth(lines[y] ?? "", width),
    );
  }

  handleInput(data: string): void {
    if (
      matchesKey(data, "escape") ||
      matchesKey(data, "ctrl+c") ||
      matchesKey(data, "ctrl+alt+m")
    ) {
      this.back();
      return;
    }
    if (data === "q") {
      this.close();
      return;
    }
    if (matchesKey(data, "tab")) {
      this.tab = (this.tab + 1) % VIEW_COUNT;
      this.scroll = 0;
    } else if (/^[12]$/u.test(data)) {
      this.tab = Number(data) - 1;
      this.scroll = 0;
    } else if (matchesKey(data, "right")) {
      this.node = this.node === null ? 0 : (this.node + 1) % 8;
      this.scroll = 0;
    } else if (matchesKey(data, "left")) {
      this.node = this.node === null ? 7 : (this.node + 7) % 8;
      this.scroll = 0;
    } else if (data === "a") {
      this.node = null;
      this.scroll = 0;
    } else if (matchesKey(data, "down") || data === "j")
      this.scroll = Math.min(75, this.scroll + 1);
    else if (matchesKey(data, "up") || data === "k")
      this.scroll = Math.max(0, this.scroll - 1);
    else return;
    this.dirty = true;
    this.tui.requestRender();
  }

  handleMouse(event: {
    type: string;
  }): { handled: boolean; focus: boolean } | undefined {
    if (event.type === "press") return { handled: true, focus: true };
    return undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.client.dispose();
  }
}
