// The Vite build writes the private descriptor before Wrangler bundles worker.ts.
declare module '*/dist/drive-release.json' {
  const data: import('./utils/driveRelease').Release;
  export default data;
}
