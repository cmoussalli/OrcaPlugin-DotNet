// Visual Studio-flavoured styling. Orca puts `dark` or `light` on <html>; both palettes follow
// VS 2022's Dark and Light themes. Installed as a constructable stylesheet (CSP-friendly).
export const CSS = `
:root {
  color-scheme: dark;
  --font: "Segoe UI", var(--orca-font-sans, system-ui), sans-serif;
  --mono: "Cascadia Mono", Consolas, var(--orca-font-mono, ui-monospace), monospace;
  --bg: #1f1f1f; --pane: #1f1f1f; --chrome: #2b2b2b; --chrome2: #252526; --header: #333337;
  --border: #3f3f46; --text: #f1f1f1; --muted: #9d9d9d; --faint: #6d6d6d;
  --hover: #3e3e40; --press: #2d2d30; --sel: #0e4a7a; --sel-inactive: #3f3f46; --sel-text: #fff;
  --accent: #3794ff; --input: #333337; --input-border: #434346; --focus: #007acc;
  --menu: #1b1b1c; --menu-border: #333337; --menu-hover: #3e3e40;
  --status: #007acc; --status-run: #ca5100; --status-build: #68217a; --status-text: #fff;
  --c-green: #89d185; --c-red: #f48771; --c-red-solid: #e51400; --c-blue: #3794ff; --c-orange: #f48c00;
  --c-yellow: #ffcc00; --c-folder: #dcb67a; --c-folder2: #e8c78e; --c-purple: #b180d7; --c-sln: #68217a;
  --c-dotnet: #512bd4; --c-cs: #388a34; --c-fs: #378bba; --c-vb: #00539c; --c-term: #3c3c3c; --c-teal: #4ec9b0;
  --log-err: #f48771; --log-warn: #dcdc8b; --log-info: #d4d4d4; --log-debug: #858585; --log-sys: #569cd6; --log-time: #6a9955;
}
:root.light {
  color-scheme: light;
  --bg: #f5f5f5; --pane: #ffffff; --chrome: #eeeef2; --chrome2: #f5f5f5; --header: #e7e8ec;
  --border: #cccedb; --text: #1e1e1e; --muted: #6d6d6d; --faint: #a0a0a0;
  --hover: #e5f3ff; --press: #cce8ff; --sel: #cce8ff; --sel-inactive: #e6e6e6; --sel-text: #1e1e1e;
  --accent: #0066b8; --input: #ffffff; --input-border: #cccedb; --focus: #007acc;
  --menu: #f9f9f9; --menu-border: #cccedb; --menu-hover: #e5f3ff;
  --c-green: #388a34; --c-red: #c42b1c; --c-red-solid: #e51400; --c-blue: #1e6fd9; --c-orange: #d16c00;
  --c-yellow: #e8a400; --c-folder: #d4a23f; --c-folder2: #e2b862; --c-purple: #6f36a8; --c-term: #2d2d30; --c-teal: #1b8a78;
  --log-err: #c42b1c; --log-warn: #8a6d00; --log-info: #1e1e1e; --log-debug: #8a8a8a; --log-sys: #0451a5; --log-time: #098658;
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  background: var(--bg); color: var(--text); font: 12px/1.4 var(--font);
  overflow: hidden; user-select: none; -webkit-font-smoothing: antialiased;
}
button, input, select { font: inherit; color: inherit; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--muted) 45%, transparent); border: 2px solid transparent; background-clip: padding-box; border-radius: 6px; }
::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--muted) 70%, transparent); }
::-webkit-scrollbar-corner { background: transparent; }

/* icon palette */
.ic { flex: none; display: block; }
.ic .g { fill: var(--c-green); } .ic .gs { stroke: var(--c-green); }
.ic .r { fill: var(--c-red-solid); } .ic .rs { stroke: var(--c-red); }
.ic .b { fill: var(--c-blue); } .ic .bs { stroke: var(--c-blue); }
.ic .o { fill: var(--c-orange); }
.ic .y { fill: var(--c-folder); } .ic .y2 { fill: var(--c-folder2); }
.ic .p { fill: var(--c-sln); }
.ic .n { fill: var(--text); } .ic .ns { stroke: var(--text); }
.ic .m { fill: var(--muted); } .ic .ms { stroke: var(--muted); }
.ic .w { fill: #fff; } .ic .ws { stroke: #fff; }
.ic .k { fill: #1e1e1e; } .ic .ks { stroke: #1e1e1e; }
.ic .t { fill: var(--c-term); } .ic .ts { stroke: var(--c-teal); }
.ic .dn { fill: var(--c-dotnet); }
.ic .cs { fill: var(--c-cs); } .ic .fs { fill: var(--c-fs); } .ic .vb { fill: var(--c-vb); }
.ic .bg { fill: var(--pane); }
.ic .lt { fill: #fff; font: 700 7.4px "Segoe UI", Arial, sans-serif; letter-spacing: -.3px; }
.ic .gs, .ic .rs, .ic .bs, .ic .ns, .ic .ms, .ic .ws, .ic .ks, .ic .ts { fill: none; }
.warning-ic .y, .ic.warn .y { fill: var(--c-yellow); }
.disabled .ic, [disabled] .ic { opacity: .4; filter: grayscale(1); }

/* layout */
#app { display: flex; flex-direction: column; height: 100vh; width: 100vw; overflow: hidden; }
#app > *, .panes, .pane, .body { min-width: 0; }
.pane { overflow: hidden; }
.toolbar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px 4px;
  background: var(--chrome); border-bottom: 1px solid var(--border); min-height: 30px;
}
.sep { width: 1px; align-self: stretch; margin: 3px 4px; background: var(--border); }
.grip { width: 4px; align-self: stretch; margin: 2px 2px 2px 0;
  background-image: radial-gradient(var(--faint) 1px, transparent 1px); background-size: 4px 4px; }
.tb {
  display: inline-flex; align-items: center; gap: 4px; height: 22px; min-width: 22px; padding: 0 3px;
  border: 1px solid transparent; border-radius: 2px; background: transparent; cursor: default; white-space: nowrap;
}
.tb:hover:not([disabled]) { background: var(--hover); border-color: color-mix(in srgb, var(--accent) 35%, transparent); }
.tb:active:not([disabled]) { background: var(--press); }
.tb.on { background: var(--press); border-color: var(--focus); }
.tb[disabled] { color: var(--faint); }
.tb.start { padding: 0 6px 0 4px; font-weight: 600; }
.tb.start .label { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.tb.drop { min-width: 14px; padding: 0; margin-left: -2px; }
select.combo, input.combo {
  height: 22px; background: var(--input); border: 1px solid var(--input-border); border-radius: 2px; padding: 0 4px; outline: none;
}
select.combo:hover, input.combo:hover { border-color: var(--focus); }
select.combo:focus, input.combo:focus { border-color: var(--focus); }
select.combo option { background: var(--menu); color: var(--text); }
input.combo.rid { width: 62px; }
input.search {
  height: 22px; min-width: 80px; flex: 1; background: var(--input); border: 1px solid var(--input-border);
  border-radius: 2px; padding: 0 6px; outline: none;
}
input.search:focus { border-color: var(--focus); }
input.search::placeholder { color: var(--faint); }

.banner { display: flex; align-items: flex-start; gap: 6px; padding: 5px 8px; border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--c-red-solid) 14%, var(--chrome)); }
.banner.warning { background: color-mix(in srgb, var(--c-yellow) 16%, var(--chrome)); }
.banner .text { flex: 1; user-select: text; }

.panes { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.pane { display: flex; flex-direction: column; min-height: 60px; background: var(--pane); }
.pane.top { flex: 0 0 auto; }
.pane.bottom { flex: 1 1 auto; }
.splitter { height: 5px; flex: none; cursor: row-resize; background: var(--chrome); border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.splitter:hover, .splitter.drag { background: var(--focus); }
.title {
  display: flex; align-items: center; gap: 6px; height: 24px; padding: 0 4px 0 8px; flex: none;
  background: var(--header); color: var(--text); font-weight: 400;
}
.pane:focus-within > .title { background: var(--focus); color: #fff; }
.pane:focus-within > .title .tb .ic .ns { stroke: #fff; } .pane:focus-within > .title .tb .ic .n { fill: #fff; }
.title .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.subbar { display: flex; align-items: center; gap: 2px; padding: 3px 4px; border-bottom: 1px solid var(--border); background: var(--chrome2); flex-wrap: wrap; flex: none; }
.subbar .label { color: var(--muted); margin: 0 2px 0 4px; }
.body { flex: 1; overflow: auto; min-height: 0; outline: none; }

/* solution explorer tree */
.tree { padding: 2px 0 6px; }
.row {
  display: flex; align-items: center; gap: 4px; height: 22px; padding-right: 6px; white-space: nowrap; cursor: default; position: relative;
}
.row:hover { background: var(--hover); }
.row.sel { background: var(--sel-inactive); }
.body:focus .row.sel, .body:focus-within .row.sel { background: var(--sel); color: var(--sel-text); }
.row .twisty { width: 16px; height: 16px; flex: none; display: grid; place-items: center; }
.row .label { overflow: hidden; text-overflow: ellipsis; }
.row .label.startup { font-weight: 700; }
.row .detail { color: var(--muted); overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.row.sel .detail { color: inherit; opacity: .75; }
.row .fill { flex: 1; min-width: 4px; }
.row .actions { display: none; gap: 1px; }
.row:hover .actions, .row.sel .actions { display: flex; }
.row .actions .tb { height: 18px; min-width: 18px; padding: 0 1px; }
.row .check { margin-left: 2px; }
.chip { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 0 5px; height: 16px; border-radius: 8px; flex: none; }
.chip .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.chip.running { color: var(--c-green); background: color-mix(in srgb, var(--c-green) 14%, transparent); }
.chip.building { color: var(--c-blue); background: color-mix(in srgb, var(--c-blue) 14%, transparent); }
.chip.waiting, .chip.stopping { color: var(--c-orange); background: color-mix(in srgb, var(--c-orange) 14%, transparent); }
.chip.crashed { color: var(--c-red); background: color-mix(in srgb, var(--c-red) 14%, transparent); }
.chip.building .dot { animation: pulse 1s ease-in-out infinite; }
.chip a { color: inherit; text-decoration: none; } .chip a:hover { text-decoration: underline; }
@keyframes pulse { 50% { opacity: .25; } }
.empty { padding: 16px 12px; color: var(--muted); text-align: center; line-height: 1.6; }
.empty .big { font-size: 13px; color: var(--text); margin-bottom: 4px; }
.inline-form { display: flex; gap: 4px; padding: 4px 6px; background: var(--chrome2); border-bottom: 1px solid var(--border); align-items: center; }

/* grids (error list, processes) */
table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; }
.grid th {
  position: sticky; top: 0; z-index: 1; background: var(--chrome2); color: var(--text); text-align: left; font-weight: 400;
  height: 22px; padding: 0 6px; border-bottom: 1px solid var(--border); border-right: 1px solid var(--border);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.grid th.sort { cursor: default; } .grid th.sort:hover { background: var(--hover); }
.grid td { height: 22px; padding: 0 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.grid td.wrap { white-space: normal; padding-top: 3px; padding-bottom: 3px; user-select: text; }
.grid tr:hover td { background: var(--hover); }
.grid tr.sel td { background: var(--sel); color: var(--sel-text); }
.grid td.ic-cell { width: 26px; padding: 0 4px; }
.grid td.num, .grid th.num { text-align: right; }
.grid td.muted { color: var(--muted); }
.grid tr.sel td.muted { color: inherit; }
.grid input[type=checkbox] { margin: 0; vertical-align: middle; accent-color: var(--focus); }

.filter-btn { gap: 4px; padding: 0 5px; }
.filter-btn.on { background: var(--press); border-color: var(--input-border); }

/* output */
.output { font: 12px/1.45 var(--mono); padding: 2px 0; user-select: text; }
.line { display: flex; gap: 8px; padding: 0 8px; white-space: pre; }
.output.wrap .line { white-space: pre-wrap; word-break: break-all; }
.line:hover { background: color-mix(in srgb, var(--hover) 60%, transparent); }
.line.sel { background: var(--sel); }
.line .t { color: var(--log-time); flex: none; }
.line .lv { flex: none; width: 3ch; font-weight: 600; }
.line .msg { flex: 1; min-width: 0; }
.line.error .lv, .line.critical .lv, .line.error .msg, .line.critical .msg { color: var(--log-err); }
.line.warn .lv, .line.warn .msg { color: var(--log-warn); }
.line.info .lv { color: var(--c-green); } .line.info .msg { color: var(--log-info); }
.line.debug .msg, .line.trace .msg, .line.debug .lv, .line.trace .lv { color: var(--log-debug); }
.line.sys .msg { color: var(--log-sys); font-style: italic; }
.line.cont .t, .line.cont .lv { visibility: hidden; }
.pins { display: flex; flex-direction: column; gap: 1px; padding: 3px 6px; border-bottom: 1px solid var(--border); background: var(--chrome2); max-height: 92px; overflow: auto; }
.pin { display: flex; align-items: center; gap: 6px; font: 11px var(--mono); }
.pin .msg { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pin .msg.error { color: var(--log-err); } .pin .msg.warn { color: var(--log-warn); }

/* tool window tabs (bottom, VS style) */
.tabs { display: flex; flex: none; background: var(--chrome); border-top: 1px solid var(--border); padding: 0 2px; gap: 1px; }
.tab { display: inline-flex; align-items: center; gap: 5px; height: 23px; padding: 0 8px; border: 0; background: transparent; color: var(--muted); border-top: 2px solid transparent; cursor: default; }
.tab:hover { color: var(--text); background: var(--hover); }
.tab.on { color: var(--accent); background: var(--pane); border-top-color: var(--focus); }
.tab .count { font-size: 10.5px; padding: 0 5px; border-radius: 7px; background: var(--c-red-solid); color: #fff; line-height: 14px; }

/* status bar */
.statusbar { display: flex; align-items: center; gap: 10px; height: 22px; padding: 0 8px; flex: none; background: var(--status); color: var(--status-text); overflow: hidden; }
.statusbar.running { background: var(--status-run); }
.statusbar.building { background: var(--status-build); }
.statusbar .msg { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: flex; align-items: center; gap: 6px; }
.statusbar .item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.statusbar .ic .ns { stroke: #fff; } .statusbar .ic .n { fill: #fff; }
.statusbar .progress { width: 60px; height: 3px; background: rgba(255,255,255,.3); overflow: hidden; border-radius: 2px; }
.statusbar .progress::after { content: ""; display: block; width: 40%; height: 100%; background: #fff; animation: slide 1.1s linear infinite; }
@keyframes slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }

/* context menu */
.menu {
  position: fixed; z-index: 50; min-width: 220px; max-width: 320px; padding: 3px 0; background: var(--menu);
  border: 1px solid var(--menu-border); box-shadow: 0 4px 14px rgba(0,0,0,.35);
}
.menu .mi { display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 16px 0 6px; white-space: nowrap; }
.menu .mi .gutter { width: 18px; display: grid; place-items: center; flex: none; }
.menu .mi .text { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.menu .mi .key { color: var(--muted); padding-left: 18px; }
.menu .mi:hover:not(.disabled) { background: var(--menu-hover); }
.menu .mi.disabled { color: var(--faint); }
.menu .ms { height: 1px; margin: 3px 4px 3px 32px; background: var(--menu-border); }
.menu .mh { padding: 4px 8px 2px 32px; color: var(--muted); font-size: 11px; }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; padding: 6px 10px; }
.kv .k { color: var(--muted); } .kv .v { user-select: text; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.muted { color: var(--muted); }
.mono { font-family: var(--mono); }
.section { padding: 6px 8px 2px; color: var(--muted); font-size: 11px; text-transform: none; display: flex; align-items: center; gap: 6px; }
.section .rule { flex: 1; height: 1px; background: var(--border); }
.section .tb { height: 18px; }

/* more icon colours */
.ic .os { stroke: var(--c-orange); fill: none; }
.ic .ys { stroke: var(--c-yellow); fill: none; }
.ic .ps { stroke: var(--pane); fill: none; }
.ic .b2 { fill: color-mix(in srgb, var(--c-blue) 70%, #fff); }
.ic.spin { animation: spin 1.1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

/* tool windows: shared bits */
/* Twelve tool windows: the strip wraps instead of hiding tabs off to the right. */
.tabs { flex-wrap: wrap; }
.tabs::-webkit-scrollbar { display: none; }
.tab { flex: none; }
.tab .count.green { background: var(--c-green); color: #000; }
.tab .count.blue { background: var(--c-blue); color: #fff; }
.tab .count.yellow { background: var(--c-yellow); color: #000; }
.tb.armed { background: color-mix(in srgb, var(--c-red-solid) 30%, transparent); border-color: var(--c-red); }
.check-label { display: inline-flex; align-items: center; gap: 4px; padding: 0 4px; white-space: nowrap; }
.check-label input { margin: 0; accent-color: var(--focus); }
.busy { display: flex; align-items: center; gap: 6px; padding: 4px 8px; color: var(--muted); border-bottom: 1px solid var(--border); background: var(--chrome2); }
.busy .bar { width: 60px; height: 3px; background: color-mix(in srgb, var(--accent) 25%, transparent); overflow: hidden; border-radius: 2px; }
.busy .bar::after { content: ""; display: block; width: 40%; height: 100%; background: var(--accent); animation: slide 1.1s linear infinite; }
.note { padding: 4px 10px; color: var(--muted); font-size: 11px; }
.note.warn { color: var(--log-warn); }
.note.err { color: var(--log-err); white-space: pre-wrap; user-select: text; }
pre.block { margin: 0; padding: 6px 10px; font: 12px/1.45 var(--mono); white-space: pre-wrap; word-break: break-word; user-select: text; }
pre.block.err { color: var(--log-err); }
.split { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.split > .body { flex: 1 1 auto; }
.details { flex: 0 0 auto; max-height: 48%; overflow: auto; border-top: 1px solid var(--border); background: var(--chrome2); }
.details .head { display: flex; align-items: center; gap: 6px; padding: 4px 8px; flex-wrap: wrap; }
.details .head .name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 80px; user-select: text; }
.form-row { display: flex; align-items: center; gap: 4px; padding: 3px 8px; flex-wrap: wrap; }
.form-row .label { color: var(--muted); }
.inline-ic { display: flex; align-items: center; gap: 5px; }
span.inline-ic { display: inline-flex; }
.qr-wrap { display: flex; gap: 12px; padding: 6px 10px; align-items: flex-start; flex-wrap: wrap; }
.qr-wrap svg.qr { flex: none; width: 200px; height: 200px; border-radius: 4px; background: #fff; }
.qr-steps { flex: 1; min-width: 220px; }
.qr-steps ol { margin: 0 0 6px; padding-left: 18px; line-height: 1.6; }
.qr-steps .note { padding-left: 0; }
.meter { display: inline-block; width: 70px; height: 7px; border-radius: 4px; background: color-mix(in srgb, var(--muted) 25%, transparent); overflow: hidden; vertical-align: middle; margin-right: 6px; }
.meter .fill { display: block; height: 100%; }
.meter.good .fill { background: var(--c-green); } .meter.ok .fill { background: var(--c-yellow); } .meter.low .fill { background: var(--c-red); }
.tag { display: inline-block; font-size: 10.5px; line-height: 15px; padding: 0 5px; border-radius: 3px; background: color-mix(in srgb, var(--muted) 20%, transparent); color: var(--text); white-space: nowrap; }
.tag.blue { background: color-mix(in srgb, var(--c-blue) 20%, transparent); color: var(--c-blue); }
.tag.green { background: color-mix(in srgb, var(--c-green) 18%, transparent); color: var(--c-green); }
.tag.red { background: color-mix(in srgb, var(--c-red) 18%, transparent); color: var(--c-red); }
.tag.yellow { background: color-mix(in srgb, var(--c-yellow) 20%, transparent); color: var(--log-warn); }
.grid td .tb { height: 18px; min-width: 18px; padding: 0 2px; }
.grid td.actions-cell { text-align: right; overflow: visible; }
.grid tr .row-actions { visibility: hidden; display: inline-flex; gap: 1px; }
.grid tr:hover .row-actions, .grid tr.sel .row-actions { visibility: visible; }
.grid td input.combo { height: 20px; width: 100%; }
.grid tr.dim td { color: var(--faint); }
.grid a.tag { margin-right: 3px; text-decoration: none; }

/* endpoints */
.links { display: flex; flex-wrap: wrap; gap: 4px; }
.link-chip { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: 9px; border: 1px solid var(--input-border); background: transparent; font-size: 11px; cursor: pointer; color: var(--accent); }
.link-chip:hover { background: var(--hover); border-color: var(--focus); }
.link-chip.off { color: var(--faint); border-style: dashed; cursor: default; }
.method { display: inline-block; min-width: 46px; font: 600 10.5px var(--mono); text-align: center; border-radius: 3px; padding: 0 4px; line-height: 16px; }
.method.GET { color: var(--c-green); background: color-mix(in srgb, var(--c-green) 14%, transparent); }
.method.POST { color: var(--c-orange); background: color-mix(in srgb, var(--c-orange) 14%, transparent); }
.method.PUT, .method.PATCH { color: var(--c-blue); background: color-mix(in srgb, var(--c-blue) 14%, transparent); }
.method.DELETE { color: var(--c-red); background: color-mix(in srgb, var(--c-red) 14%, transparent); }
.status-code { font-weight: 700; font-family: var(--mono); }
.status-code.s2 { color: var(--c-green); } .status-code.s3 { color: var(--c-blue); } .status-code.s4 { color: var(--c-orange); } .status-code.s5, .status-code.s0 { color: var(--c-red); }

/* test explorer tree */
.ttree .row .count-group { display: inline-flex; gap: 6px; font-size: 11px; color: var(--muted); }
.ttree .row .dur { color: var(--muted); font-size: 11px; min-width: 48px; text-align: right; }
.ttree .row.failed .label { color: var(--log-err); }
.secret { font-family: var(--mono); }

/* 10–13 */
.note code, .note .mono { font: 11px var(--mono); background: color-mix(in srgb, var(--muted) 16%, transparent); padding: 0 3px; border-radius: 3px; }
.note .err, .kv .err, span.err { color: var(--log-err); }
.file-link { color: var(--accent); text-decoration: none; } .file-link:hover { text-decoration: underline; }
.form-row a { color: var(--accent); text-decoration: none; } .form-row a:hover { text-decoration: underline; }
.form-row .muted, .subbar .muted { color: var(--muted); font-size: 11px; }
.charts { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; padding: 4px 8px 8px; }
.chart-card { border: 1px solid var(--border); border-radius: 4px; padding: 4px 6px 2px; background: var(--chrome2); min-width: 0; }
.chart-card .k { color: var(--muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chart-card .v { font-weight: 600; font-size: 14px; font-variant-numeric: tabular-nums; }
svg.spark { display: block; width: 100%; height: 30px; }
svg.spark polyline { fill: none; stroke: var(--accent); stroke-width: 1.4; vector-effect: non-scaling-stroke; }
svg.spark .area { fill: color-mix(in srgb, var(--accent) 18%, transparent); stroke: none; }
.grid td.wrap .chip { margin: 1px 3px 1px 0; }
.pub-card { margin: 6px 8px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--chrome2); display: flex; flex-direction: column; gap: 6px; }
.pub-card .head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pub-card .head .name { font-weight: 600; font-size: 13px; }
.pub-card .status { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pub-card .status.ok { color: var(--c-green); } .pub-card .status.bad { color: var(--log-err); }
.pub-card .actions { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
.tb.primary { background: var(--focus); border-color: var(--focus); color: #fff; padding: 0 10px; font-weight: 600; }
.tb.primary:hover:not([disabled]) { background: color-mix(in srgb, var(--focus) 85%, #fff); }
.tb.primary .ic .g, .tb.primary .ic .b { fill: #fff; } .tb.primary .ic .bs, .tb.primary .ic .gs { stroke: #fff; }
.tb.primary[disabled] { opacity: .45; color: #fff; }
.fields { display: grid; grid-template-columns: minmax(110px, max-content) minmax(0, 1fr); gap: 4px 10px; padding: 4px 10px 6px; align-items: center; }
.fields > .k { color: var(--muted); white-space: nowrap; }
.fields > .v { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; }
.fields > .v input.combo, .fields > .v select.combo { flex: 1 1 180px; min-width: 0; max-width: 460px; }
.fields > .v .hint { color: var(--muted); font-size: 11px; flex-basis: 100%; }
.fields > .v .hint.warn { color: var(--log-warn); }
.targets { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 6px; padding: 6px 8px; }
.target-card { display: flex; gap: 8px; align-items: flex-start; text-align: left; padding: 7px 8px; border: 1px solid var(--input-border); border-radius: 4px; background: var(--pane); color: var(--text); cursor: pointer; font: inherit; }
.target-card:hover { border-color: var(--focus); background: var(--hover); }
.target-card.on { border-color: var(--focus); box-shadow: inset 0 0 0 1px var(--focus); }
.target-card .t { font-weight: 600; } .target-card .d { color: var(--muted); font-size: 11px; line-height: 1.35; margin-top: 2px; }
.steps { display: flex; gap: 4px; align-items: center; padding: 6px 10px 0; color: var(--muted); font-size: 11px; flex-wrap: wrap; }
.steps .on { color: var(--accent); font-weight: 600; }
.wizard-foot { display: flex; gap: 4px; justify-content: flex-end; padding: 6px 10px; border-top: 1px solid var(--border); flex-wrap: wrap; }
`
