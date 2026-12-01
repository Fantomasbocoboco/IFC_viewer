const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  menu: svg('<path d="M4 6h16M4 12h16M4 18h10"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  fit: svg('<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><path d="M12 8l3.5 2v4L12 16l-3.5-2v-4z"/>'),
  views: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'),
  eye: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: svg('<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  xray: svg('<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2.5"/><path d="M9 9h6v6H9z"/>'),
  section: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" stroke-opacity=".45"/><path d="M2.5 12.5L12 8l9.5 4.5L12 17z"/>'),
  ruler: svg('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>'),
  layers: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  chevron: svg('<path d="M9 6l6 6-6 6"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  file: svg('<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>'),
  logo: `<svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1f6feb"/><g fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"><path d="M32 12l17 9.5v19L32 50l-17-9.5v-19z"/><path d="M32 31l17-9.5M32 31v19M32 31l-17-9.5" stroke-opacity=".75"/></g></svg>`,
};

export const toolLabels: Record<string, [keyof typeof icons, string]> = {
  fit: ['fit', 'Adatta'],
  views: ['views', 'Viste'],
  showall: ['eye', 'Mostra'],
  xray: ['xray', 'Raggi X'],
  section: ['section', 'Sezione'],
  measure: ['ruler', 'Misura'],
  categories: ['layers', 'Categorie'],
};
