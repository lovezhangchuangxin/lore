/**
 * Internal icon set for the application shell.
 *
 * Icons are plain 24×24 stroke paths rendered by UiIcon. We keep them in-repo
 * instead of depending on an icon package so that the shell has no runtime UI
 * dependency and Mod authors are not tied to a particular icon library.
 */
export const ICONS = {
  "book-filled":
    '<path fill="currentColor" stroke="none" d="M11 5.6C9.5 4.4 7.4 3.8 5 3.8H3.2c-.4 0-.7.3-.7.7v13c0 .4.3.7.7.7H5c2.4 0 4.5.6 6 1.8zm2 0c1.5-1.2 3.6-1.8 6-1.8h1.8c.4 0 .7.3.7.7v13c0 .4-.3.7-.7.7H19c-2.4 0-4.5.6-6 1.8z"/>',
  "book-open":
    '<path d="M12 6.5C10.4 5.2 8.3 4.5 5.8 4.5H3v13h2.8c2.5 0 4.6.7 6.2 2m0-13c1.6-1.3 3.7-2 6.2-2H21v13h-2.8c-2.5 0-4.6.7-6.2 2m0-13v13"/>',
  "book-plus":
    '<path d="M12 7C10.4 5.7 8.3 5 5.8 5H3v12h2.8c2.5 0 4.6.7 6.2 2m0-12c1.6-1.3 3.7-2 6.2-2H21v6"/><path d="M17 15v6m-3-3h6"/>',
  "file-plus":
    '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 12v6m-3-3h6"/>',
  "folder-plus":
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6m-3-3h6"/>',
  upload:
    '<path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
  download:
    '<path d="M12 4v12m0 0 4.5-4.5M12 16l-4.5-4.5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
  "chevron-right": '<path d="m9 5 7 7-7 7"/>',
  "chevron-left": '<path d="m15 5-7 7 7 7"/>',
  "chevron-down": '<path d="m5 9 7 7 7-7"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  "folder-open":
    '<path d="M3 8V6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1"/><path d="M3 9h18l-2 9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  "file-text":
    '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  article: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  "more-horizontal":
    '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  "panel-left-close":
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6.5-11-3 3 3 3"/>',
  "panel-left-open":
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m3.5-11 3 3-3 3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  "trash-2":
    '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m3 0-1 12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 7m5 4v6m4-6v6"/>',
  "refresh-cw":
    '<path d="M20 7v5h-5"/><path d="M19 12a7 7 0 0 0-12.4-4.3L4 10m0-6v5h5"/><path d="M4 17a7 7 0 0 0 12.4 4.3L19 19m1 6v-5h-5" transform="translate(0 -4)"/>',
  "check-circle": '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.7 2.7L16 9.5"/>',
  "alert-circle": '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5m0 3.5h.01"/>',
  loader: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  undo: '<path d="M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3"/>',
  redo: '<path d="m15 4 6 6-6 6m6-6H10a6 6 0 0 0-6 6v3"/>',
  "rotate-ccw": '<path d="M4 10a8 8 0 1 1 2.3 6"/><path d="M4 5v5h5"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
  code: '<path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16"/>',
  eye: '<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  "pen-line": '<path d="M4 20h4l10-10-4-4L4 16z"/><path d="m13 7 4 4M12 20h8"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12.5 9 5 9-5M3 17l9 5 9-5"/>',
  library:
    '<path d="M4 5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM11 5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1zM17.2 5.8l2.6-.7 3 12.1-2.6.7z" transform="translate(-2)"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4m0 13.6v2.4M5.5 5.5l1.7 1.7m9.6 9.6 1.7 1.7M2.8 12h2.4m13.6 0h2.4M5.5 18.5l1.7-1.7m9.6-9.6 1.7-1.7"/><circle cx="12" cy="12" r="7.2"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>',
  "arrow-left": '<path d="M19 12H5m0 0 6-6m-6 6 6 6"/>',
  "arrow-right": '<path d="M5 12h14m0 0-6-6m6 6-6 6"/>',
  "panel-right": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  type: '<path d="M5 6V4h14v2M12 4v16m-4 0h8"/>',
  "maximize-2": '<path d="M15 3h6v6m0-6-7 7M9 21H3v-6m0 6 7-7"/>',
  "edit-3": '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>',
  "circle-dot":
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>',
  smartphone:
    '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 5h3M11 18.25h2"/>',
} as const;

export type IconName = keyof typeof ICONS;
