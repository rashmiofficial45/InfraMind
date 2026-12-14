import { lazy, Suspense, type ComponentProps } from 'react';

const Renderer = lazy(async () => ({ default: (await import('./rich-text')).RichText }));

export function RichText(props: ComponentProps<typeof Renderer>) {
  return <Suspense fallback={<span role="status">Loading document formatting…</span>}>
    <Renderer {...props} />
  </Suspense>;
}
