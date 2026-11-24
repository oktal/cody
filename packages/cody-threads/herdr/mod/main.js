import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, machines, panes, run, spaces, terminals, theme } from "herdr";

const selectedSpace = () => spaces().find((space) => space.active);
const coreReady = () =>
  machines().some(
    (machine) => machine.name === null && machine.layout === "ready",
  );
const clean = (text) =>
  String(text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");

function openThreads(space, all, allPanes) {
  if (!space || space.machine !== null) return [];
  const tabs = new Map(
    space.tabs.map((tab, index) => [tab.id, { ...tab, order: index }]),
  );
  const byTerminal = new Map();
  for (const pane of allPanes) {
    if (pane.terminal && (!byTerminal.has(pane.terminal) || tabs.has(pane.tab)))
      byTerminal.set(pane.terminal, pane);
  }
  const rows = [];
  for (const terminal of all) {
    const id = terminal.labels?.["threads.id"];
    if (
      terminal.state !== "live" ||
      typeof terminal.address !== "string" ||
      terminal.address.includes("/") ||
      typeof id !== "string" ||
      !id.trim()
    )
      continue;
    const pane = byTerminal.get(terminal.address);
    if (!pane || !tabs.has(pane.tab)) continue;
    const tab = tabs.get(pane.tab);
    rows.push({ id, terminal, pane, tab });
  }
  return rows.sort(
    (a, b) => (a.tab?.order ?? Infinity) - (b.tab?.order ?? Infinity),
  );
}

function status(terminal) {
  if (terminal.state !== "live") return { label: "Ended", color: "dim" };
  const names = {
    working: "Working",
    blocked: "Needs you",
    done: "Done",
    idle: "Idle",
    error: "Error",
  };
  return {
    label: names[terminal.status] ?? "Live",
    color: terminal.status === "error" ? "blocked" : (terminal.status ?? "dim"),
  };
}

function focusThread(address, id) {
  if (!coreReady()) return;
  const row = openThreads(selectedSpace(), terminals(), panes()).find(
    (row) => row.terminal.address === address && row.id === id,
  );
  if (row?.terminal.state === "live" && row.pane)
    run("pane.focus", { terminal: address });
}

export default class ThreadsSidebar extends View {
  render() {
    const colors = theme();
    const space = selectedSpace();
    const ready = coreReady();
    const rows = openThreads(space, terminals(), panes());
    const shown = focused()?.terminal;
    let message = "";
    if (!space) message = "Select a local space.";
    else if (space.machine !== null)
      message = "Threads are available in local spaces only.";
    else if (!ready)
      message = "Local core unavailable — displayed threads may be stale.";
    else if (!rows.length) message = "No open threads in this space.";

    return v_flex()
      .id("threads-sidebar")
      .size_full()
      .min_h(0)
      .bg(colors.chrome)
      .text_color(colors.foreground)
      .text_size(13)
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .child(div().font_medium().child("Threads"))
          .child(
            div()
              .text_size(11)
              .text_color(colors.dim)
              .child(
                space?.machine === null && ready ? String(rows.length) : "",
              ),
          ),
      )
      .when(Boolean(message), (el) =>
        el.child(
          div()
            .px(12)
            .pb(8)
            .text_size(12)
            .text_color(colors.dim)
            .child(message),
        ),
      )
      .child(
        v_flex()
          .id("threads-list")
          .flex_1()
          .min_h(0)
          .px(6)
          .gap(2)
          .overflow_y_scrollbar()
          .children(
            rows.map(({ id, terminal, pane, tab }) => {
              const live = terminal.state === "live";
              const enabled = ready && live && Boolean(pane);
              const title = tab?.named
                ? tab.name
                : terminal.name || terminal.title || id;
              const state = status(terminal);
              const detail = !ready
                ? "Stale"
                : !live
                  ? "Ended"
                  : !pane
                    ? "No pane"
                    : state.label;
              return h_flex()
                .id(`thread-${terminal.address}`)
                .h(32)
                .flex_none()
                .px(8)
                .gap(8)
                .items_center()
                .rounded(6)
                .when(shown === terminal.address && enabled, (el) =>
                  el.bg(colors.selected),
                )
                .text_color(enabled ? colors.foreground : colors.dim)
                .tooltip(
                  `${clean(id)} · ${clean(terminal.address)}${!pane ? " · no pane in this space" : ""}`,
                )
                .when(enabled, (el) =>
                  el.cursor_pointer().hover((style) => style.bg(colors.hover)),
                )
                .on_click(() => {
                  if (enabled) focusThread(terminal.address, id);
                })
                .child(
                  div()
                    .size(5)
                    .flex_none()
                    .rounded(3)
                    .bg(
                      ready && live
                        ? (colors[state.color] ?? colors.dim)
                        : colors.dim,
                    ),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .font_medium()
                    .child(clean(title)),
                )
                .child(
                  div().text_size(10).text_color(colors.dim).child(detail),
                );
            }),
          ),
      );
  }
}
