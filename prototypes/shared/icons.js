// 统一 16px 极细线框 SVG 图标集（stroke-width="1.6"）

const SVG_ATTRS = 'width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export const ICONS = {
  pr: `<svg ${SVG_ATTRS}><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H8"/><path d="M9.5 2.5 8 4.5l1.5 2"/></svg>`,
  folder: `<svg ${SVG_ATTRS}><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z"/></svg>`,
  inbox: `<svg ${SVG_ATTRS}><path d="M2.5 9.5h3.2l1.1 1.8h2.4l1.1-1.8h3.2"/><path d="M3.2 3.5h9.6l1.2 6v3a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-3l1.2-6Z"/></svg>`,
  search: `<svg ${SVG_ATTRS}><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>`,
  rocket: `<svg ${SVG_ATTRS}><path d="M9.5 2.5c2.2 0 4 1.8 4 4 0 2.8-2.6 5.2-5.5 6.5l-2.5-2.5C6.8 7.6 9.2 5 12 5"/><path d="M6 10 3.5 12.5"/><circle cx="10" cy="6" r="1"/></svg>`,
  copy: `<svg ${SVG_ATTRS}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7"/></svg>`,
  external: `<svg ${SVG_ATTRS}><path d="M6 3.5H3.5A1.5 1.5 0 0 0 2 5v7.5A1.5 1.5 0 0 0 3.5 14H11a1.5 1.5 0 0 0 1.5-1.5V10"/><path d="M9 2.5h4.5V7"/><path d="M13.5 2.5 7 9"/></svg>`,
  check: `<svg ${SVG_ATTRS}><path d="m3.5 8.5 3 3 6-6.5"/></svg>`,
  close: `<svg ${SVG_ATTRS}><path d="m4 4 8 8M12 4l-8 8"/></svg>`,
  pending: `<svg ${SVG_ATTRS}><circle cx="8" cy="8" r="5.5" stroke-dasharray="2.4 2.2"/></svg>`,
  approved: `<svg ${SVG_ATTRS}><circle cx="8" cy="8" r="5.5"/><path d="m5.5 8.2 1.8 1.8 3.4-3.6"/></svg>`,
  rejected: `<svg ${SVG_ATTRS}><circle cx="8" cy="8" r="5.5"/><path d="M8 5.2v3.2M8 10.8h.01"/></svg>`,
  spark: `<svg ${SVG_ATTRS}><path d="M8 2v2.5M8 11.5V14M2 8h2.5M11.5 8H14M4 4l1.8 1.8M10.2 10.2 12 12M12 4l-1.8 1.8M5.8 10.2 4 12"/></svg>`,
};
