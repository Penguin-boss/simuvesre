export const pageLoaders = {
  landing: () => import('../pages/Landing'),
  studio: () => import('../pages/Studio'),
  lab: () => import('../pages/Lab'),
  compare: () => import('../pages/Compare'),
  library: () => import('../pages/Library'),
  experiments: () => import('../pages/MyExperiments'),
  demo: () => import('../pages/Demo'),
  about: () => import('../pages/About'),
  notFound: () => import('../pages/NotFound'),
};

/** Prefetches the route chunk for an internal path on pointer/focus intent. */
export function prefetchForPath(path: string): void {
  const clean = path.split(/[?#]/)[0];
  let loader: (() => Promise<unknown>) | undefined;
  if (clean === '/' || clean === '') loader = pageLoaders.landing;
  else if (clean === '/studio') loader = pageLoaders.studio;
  else if (clean === '/library') loader = pageLoaders.library;
  else if (clean === '/experiments') loader = pageLoaders.experiments;
  else if (clean === '/demo') loader = pageLoaders.demo;
  else if (clean === '/about') loader = pageLoaders.about;
  else if (clean.startsWith('/lab/')) loader = pageLoaders.lab;
  else if (clean.startsWith('/compare/')) loader = pageLoaders.compare;
  if (loader) void loader().catch(() => undefined);
}
