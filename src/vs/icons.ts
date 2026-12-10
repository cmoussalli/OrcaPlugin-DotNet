// 16px icons in the spirit of Visual Studio's image catalog, drawn for Orca Dot Net.
// Colours come from CSS classes (see style.ts) so both themes get the right contrast:
//   g green · r red · b blue · o orange · y yellow · p purple · n neutral (text) · m muted · w white
import type { ProjectInfo } from '../protocol'

const P: Record<string, string> = {
  solution:
    '<rect x="1.5" y="1.5" width="13" height="13" rx="2" class="p"/><path d="M4.5 5.5h7M4.5 8h7M4.5 10.5h4.5" stroke-width="1.3" class="ws"/>',
  folder:
    '<path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" class="y"/>',
  'folder-open':
    '<path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.4a1 1 0 0 1 1 1V6H4.2a1 1 0 0 0-.95.68L1.5 12z" class="y"/><path d="M3.3 6.9a1 1 0 0 1 .95-.7h10.3a.6.6 0 0 1 .57.8l-1.7 5.3a1 1 0 0 1-.95.7H1.8z" class="y2"/>',
  properties:
    '<path d="M10.6 1.8a3.4 3.4 0 0 0-3.2 4.5L1.9 11.8a1.3 1.3 0 0 0 0 1.8l.5.5a1.3 1.3 0 0 0 1.8 0l5.5-5.5a3.4 3.4 0 0 0 4.5-3.2l-.1-.6-1.9 1.9-1.9-.3-.3-1.9 1.9-1.9z" class="m"/>',
  dependencies:
    '<rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1" class="m"/><rect x="9" y="1.5" width="5.5" height="5.5" rx="1" class="b"/><rect x="1.5" y="9" width="5.5" height="5.5" rx="1" class="b"/><rect x="9" y="9" width="5.5" height="5.5" rx="1" class="m"/>',
  framework: '<rect x="2" y="2" width="12" height="12" rx="2" class="dn"/><path d="M5 11V5l6 6V5" stroke-width="1.4" fill="none" class="ws"/>',
  profile:
    '<circle cx="8" cy="8" r="6.2" fill="none" stroke-width="1.3" class="gs"/><path d="M6.4 5.2v5.6L11 8z" class="g"/>',
  play: '<path d="M4 2.2v11.6a.5.5 0 0 0 .76.43l9.1-5.8a.5.5 0 0 0 0-.86l-9.1-5.8A.5.5 0 0 0 4 2.2z" class="g"/>',
  'play-outline':
    '<path d="M4.5 2.9v10.2L12.6 8z" fill="none" stroke-width="1.3" stroke-linejoin="round" class="gs"/>',
  stop: '<rect x="3" y="3" width="10" height="10" rx="1" class="r"/>',
  'stop-all':
    '<rect x="1.5" y="1.5" width="8.5" height="8.5" rx="1" class="r" opacity=".5"/><rect x="5.5" y="5.5" width="9" height="9" rx="1" class="r"/>',
  restart:
    '<path d="M13 8a5 5 0 1 1-1.46-3.54" fill="none" stroke-width="1.6" stroke-linecap="round" class="bs"/><path d="M13.6 1.8v4.1H9.5z" class="b"/>',
  build:
    '<path d="M2 12.6 8.2 6.4l1.4 1.4-6.2 6.2a1 1 0 0 1-1.4-1.4z" class="m"/><path d="M7.3 3.2 9.6 1l5.4 5.4-1.9 1.9-1-1-1.5 1.5-1.6-1.6 1.5-1.5-.9-.9-1 1z" class="b"/>',
  rebuild:
    '<path d="M2.5 13.5 7.3 8.7l1.2 1.2-4.8 4.8a.85.85 0 0 1-1.2-1.2z" class="m"/><path d="M6.6 5.6 8.5 3.7l4 4-1.6 1.6-.8-.8-1.2 1.2L7.6 8.4l1.2-1.2-.7-.7-.8.8z" class="b"/><path d="M2.2 6.2A5.2 5.2 0 0 1 9.6 1.4" fill="none" stroke-width="1.3" stroke-linecap="round" class="gs"/><path d="M1 3.6l1.3 2.9 2.7-1.6z" class="g"/>',
  clean:
    '<path d="M10.2 1.3 12 3.1 8.4 6.7 6.6 4.9z" class="m"/><path d="M5.4 5.6 9.7 9.9 7.3 14.6c-1.8.1-4.6-1.6-5.9-4.3z" class="o"/><path d="M4.6 9.6l-1.7 1.3M6.1 11l-1.4 1.9" stroke-width="1" class="ws"/>',
  restore:
    '<path d="M2 5.2 8 2l6 3.2v6.1L8 14.5l-6-3.2z" class="m"/><path d="M8 5v5.6M5.6 8.4 8 10.8l2.4-2.4" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="ws"/>',
  flame:
    '<path d="M8.1 1c.5 2.4 4.4 3.7 4.4 8.2A4.5 4.5 0 0 1 8 14a4.5 4.5 0 0 1-4.5-4.6c0-2 1-3.4 2.3-4.4 0 1.7.7 2.8 1.6 3.2C7 5.6 7.3 3 8.1 1z" class="o"/><path d="M8 13.4a2.1 2.1 0 0 1-2.1-2.1c0-1.3 1.2-2 1.6-3.3.9.9 2.6 1.7 2.6 3.3A2.1 2.1 0 0 1 8 13.4z" class="y"/>',
  refresh:
    '<path d="M13.2 6.5A5.3 5.3 0 0 0 3.4 4.8M2.8 9.5a5.3 5.3 0 0 0 9.8 1.7" fill="none" stroke-width="1.4" stroke-linecap="round" class="bs"/><path d="M2.4 1.8v4h4zM13.6 14.2v-4h-4z" class="b"/>',
  'collapse-all':
    '<rect x="4.5" y="1.5" width="10" height="10" rx="1" fill="none" stroke-width="1.1" class="ns"/><path d="M2.5 4.5v9a1 1 0 0 0 1 1h9" fill="none" stroke-width="1.1" class="ns"/><path d="M7 6.5h5" stroke-width="1.4" class="ns"/>',
  search:
    '<circle cx="6.5" cy="6.5" r="4.3" fill="none" stroke-width="1.5" class="ns"/><path d="m9.7 9.7 4.6 4.6" stroke-width="1.8" stroke-linecap="round" class="ns"/>',
  error:
    '<circle cx="8" cy="8" r="6.8" class="r"/><path d="m5.5 5.5 5 5m0-5-5 5" stroke-width="1.6" stroke-linecap="round" class="ws"/>',
  warning:
    '<path d="M7.13 1.9a1 1 0 0 1 1.74 0l6.3 11.1a1 1 0 0 1-.87 1.5H1.7a1 1 0 0 1-.87-1.5z" class="y"/><path d="M8 5.6v4.2" stroke-width="1.6" stroke-linecap="round" class="ks"/><circle cx="8" cy="12" r=".95" class="k"/>',
  info:
    '<circle cx="8" cy="8" r="6.8" class="b"/><path d="M8 7.2v4.6" stroke-width="1.6" stroke-linecap="round" class="ws"/><circle cx="8" cy="4.9" r="1" class="w"/>',
  pin: '<path d="M9.8 1.5 14.5 6.2l-1.1 1.1-1-.3-2.6 2.6.2 2.8-1 1L6.3 10.7 2.6 14.4l-1-1 3.7-3.7L2.6 7l1-1 2.8.2L9 3.6l-.3-1z" class="m"/>',
  send: '<path d="M1.5 7.6 14.3 2.1a.4.4 0 0 1 .55.5L9.4 14.3a.4.4 0 0 1-.74 0L6.8 9.2 1.6 8.3a.4.4 0 0 1-.1-.7z" class="b"/><path d="M6.8 9.2 14.5 2.3" stroke-width="1" class="ws"/>',
  agent:
    '<path d="M8 1.2 9.5 5.6 14 7.1 9.5 8.6 8 13 6.5 8.6 2 7.1l4.5-1.5z" class="p"/><path d="m12.6 10.8.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" class="o"/>',
  terminal:
    '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" class="t"/><path d="m4 6 2.2 2L4 10M7.8 10.5h4" fill="none" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" class="ws"/>',
  star: '<path d="m8 1.4 2 4.2 4.6.6-3.4 3.2.9 4.6L8 11.7l-4.1 2.3.9-4.6L1.4 6.2 6 5.6z" class="y"/>',
  'star-outline':
    '<path d="m8 1.4 2 4.2 4.6.6-3.4 3.2.9 4.6L8 11.7l-4.1 2.3.9-4.6L1.4 6.2 6 5.6z" fill="none" stroke-width="1.1" class="ms"/>',
  rocket:
    '<path d="M9.7 2.2c1.7-.8 3.5-.9 4.1-.7.2.6.1 2.4-.7 4.1L8.4 10.3 5.7 7.6z" class="b"/><path d="M5.7 7.6 3.1 7.3l2-2.3 2.9.3zM8.4 10.3l.3 2.6 2.3-2-.3-2.9z" class="m"/><path d="M4.5 10.2c-1.2.4-2 1.6-2.2 3.5 1.9-.2 3.1-1 3.5-2.2z" class="o"/>',
  'chevron-right': '<path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke-width="1.4" class="ms"/>',
  'chevron-down': '<path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke-width="1.4" class="ms"/>',
  'caret-down': '<path d="m4.5 6.5 3.5 3.5 3.5-3.5z" class="n"/>',
  close: '<path d="m4 4 8 8m0-8-8 8" stroke-width="1.4" stroke-linecap="round" class="ns"/>',
  clear:
    '<path d="M2 3.5h8M2 6.5h8M2 9.5h5" stroke-width="1.3" class="ns"/><path d="m10 9 4 4m0-4-4 4" stroke-width="1.5" stroke-linecap="round" class="rs"/>',
  wrap:
    '<path d="M2 3.5h12M2 7.5h9.5a2 2 0 0 1 0 4H8M2 11.5h3.5" fill="none" stroke-width="1.3" stroke-linecap="round" class="ns"/><path d="M9.5 9.6 7.4 11.5l2.1 1.9z" class="n"/>',
  'scroll-lock':
    '<rect x="3.5" y="7" width="9" height="7" rx="1" class="m"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke-width="1.4" class="ms"/>',
  'go-to':
    '<path d="M2 8h8M7 4.5 10.5 8 7 11.5" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="bs"/><path d="M12.5 2.5v11" stroke-width="1.4" class="ns"/>',
  external:
    '<path d="M9 2.5h4.5V7M13.3 2.7 7.5 8.5" fill="none" stroke-width="1.4" stroke-linecap="round" class="bs"/><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" fill="none" stroke-width="1.2" class="ns"/>',
  process:
    '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke-width="1.1" class="ns"/><path d="M1.5 5.5h13" stroke-width="1.1" class="ns"/><path d="m3.5 11 2.5-2.5 2 1.5 3.5-3.5" fill="none" stroke-width="1.3" stroke-linejoin="round" class="gs"/>',
  plug: '<path d="M5.5 1.5v3M10.5 1.5v3" stroke-width="1.4" stroke-linecap="round" class="ns"/><path d="M3.5 4.5h9v2.5a4.5 4.5 0 0 1-9 0z" class="m"/><path d="M8 11.5v3" stroke-width="1.6" class="ns"/>',
  kill: '<circle cx="8" cy="8" r="6.3" fill="none" stroke-width="1.4" class="rs"/><path d="m5.5 5.5 5 5m0-5-5 5" stroke-width="1.5" stroke-linecap="round" class="rs"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 4.8" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="ns"/>',
  format:
    '<path d="M2 3.5h12M5 6.5h9M5 9.5h9M2 12.5h12" stroke-width="1.3" stroke-linecap="round" class="ns"/><path d="M2 6v4l2-2z" class="b"/>',
  'output-pane':
    '<rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke-width="1.1" class="ns"/><path d="M4 6h8M4 8.5h8M4 11h5" stroke-width="1.1" class="bs"/>',
  'error-list':
    '<rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke-width="1.1" class="ns"/><circle cx="5" cy="6.2" r="1.5" class="r"/><path d="M7.5 6.2h5" stroke-width="1.1" class="ns"/><path d="m5 8.6 1.5 2.6h-3z" class="y"/><path d="M7.5 10.2h5" stroke-width="1.1" class="ns"/>',
  dot: '<circle cx="8" cy="8" r="3.6"/>',
  globe:
    '<circle cx="8" cy="8" r="6" fill="none" stroke-width="1.2" class="bs"/><path d="M2 8h12M8 2c-2.2 2.4-2.2 9.6 0 12M8 2c2.2 2.4 2.2 9.6 0 12" fill="none" stroke-width="1" class="bs"/>',
  flask:
    '<path d="M6 1.5h4M6.7 1.7v4L2.5 12.6a1.2 1.2 0 0 0 1 1.9h9a1.2 1.2 0 0 0 1-1.9L9.3 5.7v-4" fill="none" stroke-width="1.2" stroke-linejoin="round" class="ns"/><path d="M4.6 9.8h6.8l1.5 2.8a.6.6 0 0 1-.5.9H3.6a.6.6 0 0 1-.5-.9z" class="g"/>',
  package:
    '<path d="M8 1.4 14 4.4v7.2l-6 3-6-3V4.4z" class="b"/><path d="M2.2 4.5 8 7.4l5.8-2.9M8 7.4v7" fill="none" stroke-width="1" class="ws"/><path d="m5 3 6 3" stroke-width="1" class="ws"/>',
  database:
    '<path d="M2.5 3.8v8.4c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2V3.8" class="b"/><ellipse cx="8" cy="3.8" rx="5.5" ry="2.2" class="b2"/><path d="M2.5 8c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2" fill="none" stroke-width="1" class="ws"/>',
  gear:
    '<path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" stroke-width="1.8" stroke-linecap="round" class="ms"/><circle cx="8" cy="8" r="3.6" class="m"/><circle cx="8" cy="8" r="1.5" class="bg"/>',
  key: '<circle cx="5" cy="8" r="3" fill="none" stroke-width="1.6" class="os"/><path d="M8 8h6.3M12.4 8v2.6M14.3 8v2" fill="none" stroke-width="1.6" stroke-linecap="round" class="os"/>',
  shield:
    '<path d="M8 1.4 13.6 3.5v4.3c0 3.2-2.4 5.6-5.6 6.8-3.2-1.2-5.6-3.6-5.6-6.8V3.5z" class="r"/><path d="M8 4.6v4.1" stroke-width="1.6" stroke-linecap="round" class="ws"/><circle cx="8" cy="11" r=".95" class="w"/>',
  'arrow-up': '<path d="M8 13.5v-10M3.8 7.6 8 3.4l4.2 4.2" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="bs"/>',
  plus: '<path d="M8 2.8v10.4M2.8 8h10.4" stroke-width="1.7" stroke-linecap="round" class="gs"/>',
  trash:
    '<path d="M2.8 4.3h10.4M6.3 4.3V2.6h3.4v1.7" fill="none" stroke-width="1.3" stroke-linejoin="round" class="ns"/><path d="m4.2 4.3.8 9.4h6l.8-9.4M6.8 6.8v4.6M9.2 6.8v4.6" fill="none" stroke-width="1.2" stroke-linejoin="round" class="ns"/>',
  eye: '<path d="M1.4 8S3.9 3.4 8 3.4 14.6 8 14.6 8 12.1 12.6 8 12.6 1.4 8 1.4 8z" fill="none" stroke-width="1.3" class="ns"/><circle cx="8" cy="8" r="2.1" class="n"/>',
  pass: '<circle cx="8" cy="8" r="6.8" class="g"/><path d="m4.9 8.2 2.1 2.1 4.1-4.4" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="ps"/>',
  skip: '<circle cx="8" cy="8" r="6.2" fill="none" stroke-width="1.5" class="ys"/><path d="M5.3 8h5.4" stroke-width="1.7" stroke-linecap="round" class="ys"/>',
  notrun: '<circle cx="8" cy="8" r="6" fill="none" stroke-width="1.3" class="ms"/>',
  running: '<circle cx="8" cy="8" r="6" fill="none" stroke-width="1.8" stroke-dasharray="10 4.5" stroke-linecap="round" class="bs"/>',
  cert: '<rect x="1.5" y="2.5" width="13" height="9" rx="1" fill="none" stroke-width="1.2" class="ns"/><path d="M4 5.4h8M4 7.9h3.5" stroke-width="1.1" class="ns"/><circle cx="11" cy="10.6" r="2.4" class="o"/><path d="m9.9 12.6-.6 2.2 1.7-.9 1.7.9-.6-2.2" class="o"/>',
  send2: '<path d="M2 8h9M8 4.5 11.5 8 8 11.5" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="gs"/><path d="M13.5 3v10" stroke-width="1.5" stroke-linecap="round" class="gs"/>',
  // Files in the Solution Explorer
  file: '<path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke-width="1.1" stroke-linejoin="round" class="ns"/><path d="M9.5 1.5v3h3" fill="none" stroke-width="1.1" class="ns"/>',
  'file-code':
    '<path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke-width="1.1" stroke-linejoin="round" class="ms"/><path d="M9.5 1.5v3h3" fill="none" stroke-width="1.1" class="ms"/><path d="M7 7.5 5.2 9.5 7 11.5M9 7.5l1.8 2L9 11.5" fill="none" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" class="bs"/>',
  'file-json':
    '<path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke-width="1.1" stroke-linejoin="round" class="ms"/><path d="M9.5 1.5v3h3" fill="none" stroke-width="1.1" class="ms"/><path d="M7 7c-.8 0-1 .4-1 1v.6c0 .4-.3.7-.7.7.4 0 .7.3.7.7v.6c0 .6.2 1 1 1M9 7c.8 0 1 .4 1 1v.6c0 .4.3.7.7.7-.4 0-.7.3-.7.7v.6c0 .6-.2 1-1 1" fill="none" stroke-width="1" class="os"/>',
  workflow:
    '<circle cx="3.5" cy="4" r="2" class="b"/><circle cx="12.5" cy="4" r="2" class="m"/><circle cx="8" cy="12" r="2" class="g"/><path d="M5.5 4h5M4.6 5.7 7 10.3M11.4 5.7 9 10.3" fill="none" stroke-width="1.1" class="ms"/>',
  // 10–13
  'new-item':
    '<path d="M3 1.5h6l3.5 3.5v3" fill="none" stroke-width="1.1" class="ns"/><path d="M3 1.5v13h5" fill="none" stroke-width="1.1" class="ns"/><path d="M9 1.5V5h3.5" fill="none" stroke-width="1.1" class="ns"/><circle cx="12" cy="12" r="3.4" class="g"/><path d="M12 10v4M10 12h4" stroke-width="1.3" class="ws"/>',
  reference:
    '<rect x="1.5" y="2" width="5.5" height="5" rx="1" class="b"/><rect x="9" y="9" width="5.5" height="5" rx="1" class="m"/><path d="M4.2 7v3.5a1 1 0 0 0 1 1H9" fill="none" stroke-width="1.2" class="ns"/><path d="m7.6 9.8 1.6 1.7-1.6 1.7" fill="none" stroke-width="1.2" class="ns"/>',
  container:
    '<path d="M1.5 6.5h13v5.2a1.5 1.5 0 0 1-1.5 1.5H3a1.5 1.5 0 0 1-1.5-1.5z" class="b"/><path d="M3 3.5h2.6v2.6H3zM5.9 3.5h2.6v2.6H5.9zM8.8 3.5h2.6v2.6H8.8zM5.9.7h2.6v2.6H5.9z" class="m"/><path d="M4 9.5h8" stroke-width="1" class="ws"/>',
  aspire2: '<path d="M8 1.5 14.5 13.5h-13z" class="dn"/><path d="M8 6.2 10.8 11.4H5.2z" class="bg"/>',
  chart:
    '<path d="M1.5 1.5v13h13" fill="none" stroke-width="1.2" class="ns"/><path d="m3.5 11 3-4 2.5 2 4-5.5" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="gs"/>',
  branch:
    '<circle cx="4.5" cy="3.5" r="1.8" fill="none" stroke-width="1.3" class="ns"/><circle cx="4.5" cy="12.5" r="1.8" fill="none" stroke-width="1.3" class="ns"/><circle cx="11.5" cy="5.5" r="1.8" fill="none" stroke-width="1.3" class="bs"/><path d="M4.5 5.3v5.4M11.5 7.3c0 2.5-3 2.2-6.4 3.8" fill="none" stroke-width="1.3" class="ms"/>',
  copy: '<rect x="5.5" y="5.5" width="8.5" height="9" rx="1" fill="none" stroke-width="1.2" class="ns"/><path d="M10.5 5.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h2.5" fill="none" stroke-width="1.2" class="ms"/>',
  save: '<path d="M2 2.5a1 1 0 0 1 1-1h8.5L14 4v8.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" class="b"/><rect x="4.5" y="1.5" width="6" height="4" class="w"/><rect x="4" y="8.5" width="8" height="5" rx=".5" class="w"/>',
  trace:
    '<path d="M1.5 8h3l1.5-4 2.5 8 2-6 1.2 2h2.8" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="os"/>',
  dump: '<rect x="2" y="2" width="12" height="12" rx="1.5" fill="none" stroke-width="1.2" class="ns"/><path d="M5 5h6M5 8h6M5 11h3" stroke-width="1.2" class="ms"/><circle cx="12" cy="12" r="3" class="p"/><path d="M12 10.5v2.2M10.9 11.8l1.1 1.1 1.1-1.1" fill="none" stroke-width="1" class="ws"/>',
  // 14. Publish
  publish:
    '<path d="M2 10v3.3a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V10" fill="none" stroke-width="1.3" stroke-linecap="round" class="ns"/><path d="M8 11V2.4M4.7 5.5 8 2.2l3.3 3.3" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="bs"/>',
  server:
    '<rect x="2" y="2" width="12" height="5" rx="1" fill="none" stroke-width="1.2" class="ns"/><rect x="2" y="9" width="12" height="5" rx="1" fill="none" stroke-width="1.2" class="ns"/><circle cx="4.8" cy="4.5" r=".9" class="g"/><circle cx="4.8" cy="11.5" r=".9" class="g"/><path d="M8 4.5h3.5M8 11.5h3.5" stroke-width="1.1" class="ms"/>',
  cloud:
    '<path d="M4.4 12.8a3 3 0 0 1-.3-6 4.2 4.2 0 0 1 8-.9 3.4 3.4 0 0 1 .4 6.9z" class="b"/>',
  ftp: '<rect x="1.5" y="3" width="13" height="10" rx="1.2" fill="none" stroke-width="1.2" class="ns"/><path d="M4 6.2h2.2M4 6.2v4M4 8.2h1.8M7.4 6.2h2.4M8.6 6.2v4M11 10.2v-4h1.3a1.1 1.1 0 0 1 0 2.2H11" fill="none" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" class="bs"/>',
  // 15. MAUI and devices
  device:
    '<rect x="4" y="1.5" width="8" height="13" rx="1.5" fill="none" stroke-width="1.3" class="ns"/><path d="M5.3 3.3h5.4v7.6H5.3z" class="b"/><path d="M7 12.7h2" stroke-width="1.2" stroke-linecap="round" class="ns"/>',
  emulator:
    '<rect x="4" y="1.5" width="8" height="13" rx="1.5" fill="none" stroke-width="1.3" class="ms"/><path d="M5.3 3.3h5.4v7.6H5.3z" class="g"/><path d="M7.2 5.4v3.5L10 7.1z" class="w"/>',
  wifi:
    '<path d="M1.8 6.2a8.8 8.8 0 0 1 12.4 0M4 8.5a5.6 5.6 0 0 1 8 0M6.2 10.8a2.5 2.5 0 0 1 3.6 0" fill="none" stroke-width="1.4" stroke-linecap="round" class="bs"/><circle cx="8" cy="13" r="1.2" class="b"/>',
  usb:
    '<path d="M8 2.5v9.5" stroke-width="1.3" class="ns"/><path d="M6.4 3.6 8 1.3l1.6 2.3z" class="n"/><path d="M8 10 4.6 8V6.4M8 8.6l3.4-2V5" fill="none" stroke-width="1.2" stroke-linejoin="round" class="ns"/><circle cx="4.6" cy="5.6" r="1.1" class="n"/><rect x="10.6" y="3.5" width="1.7" height="1.7" class="n"/><circle cx="8" cy="13.2" r="1.6" class="n"/>',
  qr: '<path d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2z" fill="none" stroke-width="1.2" class="ns"/><path d="M3.9 3.9h1.2v1.2H3.9zM10.9 3.9h1.2v1.2h-1.2zM3.9 10.9h1.2v1.2H3.9zM9 9h2v2H9zM12 9h2v2h-2zM10.5 12h2.5v2h-2.5z" class="n"/>',
  camera:
    '<path d="M1.5 5a1 1 0 0 1 1-1h2.2l1.1-1.6h4.4L11.3 4h2.2a1 1 0 0 1 1 1v7.3a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" class="m"/><circle cx="8" cy="8.4" r="2.7" fill="none" stroke-width="1.4" class="ws"/>',
  unlink:
    '<path d="M6.6 9.4 4.9 11.1a2 2 0 0 1-2.8-2.8l1.7-1.7M9.4 6.6l1.7-1.7a2 2 0 0 1 2.8 2.8l-1.7 1.7" fill="none" stroke-width="1.4" stroke-linecap="round" class="ns"/><path d="M5.2 1.8v2.2M1.8 5.2H4M10.8 14.2V12M14.2 10.8H12" stroke-width="1.2" stroke-linecap="round" class="rs"/>',
  link: '<path d="M6.8 9.2 9.2 6.8M5.9 7.3l-1.8 1.8a2.2 2.2 0 0 0 3.1 3.1l1.8-1.8M10.1 8.7l1.8-1.8a2.2 2.2 0 0 0-3.1-3.1L7 5.6" fill="none" stroke-width="1.4" stroke-linecap="round" class="bs"/>',
  android:
    '<path d="M3 9.5a5 5 0 0 1 10 0z" class="g"/><path d="M4.6 5.2 3.5 3.4M11.4 5.2l1.1-1.8" stroke-width="1.1" stroke-linecap="round" class="gs"/><circle cx="6" cy="7.6" r=".7" class="w"/><circle cx="10" cy="7.6" r=".7" class="w"/><path d="M3 10.5h10v1.8a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 12.3z" class="g"/>',
  windows: '<path d="M1.5 3.2 6.8 2.5v5H1.5zM7.8 2.4l6.7-.9v6H7.8zM1.5 8.5h5.3v5l-5.3-.7zM7.8 8.5h6.7v6l-6.7-.9z" class="b"/>',
  apple:
    '<path d="M10.6 1.5c.1 1-.3 2-1 2.6-.6.6-1.5 1-2.3.9-.1-1 .4-1.9 1-2.5.6-.6 1.6-1 2.3-1zM13.4 11.4c-.4.9-.6 1.3-1.1 2.1-.7 1-1.6 2.3-2.8 2.3-1 0-1.3-.7-2.7-.7s-1.7.7-2.7.7c-1.2 0-2-1.2-2.7-2.2C-.6 10.7-.8 7.3.4 5.5c.9-1.3 2.2-2 3.4-2 1.3 0 2.1.7 3.1.7s1.7-.7 3.2-.7c1.1 0 2.3.6 3.1 1.7-2.7 1.5-2.3 5.4.2 6.2z" transform="translate(1.3 .2) scale(.85)" class="n"/>'
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const parser = new DOMParser()

export type IconName = keyof typeof P | string

/** A fresh SVG element; `title` becomes its accessible name. */
export function icon(name: IconName, cls = ''): SVGSVGElement {
  const body = P[name] ?? P.dot
  const doc = parser.parseFromString(
    `<svg xmlns="${SVG_NS}" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${body}</svg>`,
    'image/svg+xml'
  )
  const svg = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement
  svg.setAttribute('class', `ic ${cls}`.trim())
  return svg
}

const LANG: Record<ProjectInfo['language'], { text: string; cls: string }> = {
  csharp: { text: 'C#', cls: 'cs' },
  fsharp: { text: 'F#', cls: 'fs' },
  vb: { text: 'VB', cls: 'vb' }
}

const KIND_BADGE: Partial<Record<ProjectInfo['kind'], string>> = {
  web: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><circle cx="12.2" cy="12.2" r="2.5" class="b"/><path d="M9.7 12.2h5M12.2 9.7c-1 1.1-1 3.9 0 5" stroke-width=".7" fill="none" class="ws"/>',
  blazor: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><circle cx="12.2" cy="12.2" r="2.5" class="dn"/>',
  aspire: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><path d="m12.2 9.4 2.4 4.4H9.8z" class="dn"/>',
  maui: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><rect x="10.6" y="9.6" width="3.2" height="5.2" rx=".6" class="dn"/>',
  test: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><path d="M11.2 9.5h2M11.6 9.5v1.6l-1.8 3.1a.5.5 0 0 0 .43.75h3.9a.5.5 0 0 0 .43-.75l-1.8-3.1V9.5" class="o"/>',
  worker: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><circle cx="12.2" cy="12.2" r="2.1" fill="none" stroke-width="1.2" class="ts"/>',
  console: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><path d="m10.7 10.9 1.3 1.3-1.3 1.3M12.6 13.7h1.5" fill="none" stroke-width=".9" class="ns"/>',
  desktop: '<circle cx="12.2" cy="12.2" r="3.3" class="bg"/><rect x="10.2" y="10.4" width="4" height="3" rx=".4" class="b"/>'
}

/** The project glyph: a language tile (C#, F#, VB) with a small badge for its kind. */
export function projectIcon(project: Pick<ProjectInfo, 'language' | 'kind'>): SVGSVGElement {
  const lang = LANG[project.language] ?? LANG.csharp
  const badge = KIND_BADGE[project.kind] ?? ''
  const body =
    `<rect x=".5" y="1" width="13" height="12" rx="1.8" class="${lang.cls}"/>` +
    `<text x="7" y="9.8" text-anchor="middle" class="lt">${lang.text}</text>${badge}`
  const doc = parser.parseFromString(
    `<svg xmlns="${SVG_NS}" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${body}</svg>`,
    'image/svg+xml'
  )
  const svg = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement
  svg.setAttribute('class', 'ic')
  return svg
}
