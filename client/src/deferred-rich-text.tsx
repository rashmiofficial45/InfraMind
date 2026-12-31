import { lazy, Suspense, useState, type ComponentProps, type ReactNode } from 'react';

// Defer Markdown and math parsing until a view actually needs rich text. The landing page can show
// the preset picker without loading the renderer.
type Props = ComponentProps<typeof import('./rich-text').RichText> & { pending?: ReactNode };
let loaded: typeof import('./rich-text') | undefined;
export const loadRichText = async () => (loaded = await import('./rich-text'));
// React keeps a placeholder on screen for a moment even when the code has arrived, and every line
// moves when it goes. Once the renderer is loaded, new answers use it directly. The choice is fixed
// for the life of a component, so an answer never remounts halfway.
const useLoaded = () => useState(() => loaded)[0];
const Renderer = lazy(async () => {
  const { RichText } = await loadRichText();
  // Resolve this same lazy boundary during the wait for the first token.
  // The status stays visible without routing it through Markdown.
  return { default: ({ pending, ...props }: Props) => pending ?? <RichText {...props}/> };
});

export function RichText(props: Props) {
  const ready = useLoaded();
  if (ready) {
    const { pending, ...rest } = props;
    return pending ?? <ready.RichText {...rest}/>;
  }
  return <Suspense fallback={props.pending ?? <span role="status">Loading document formatting…</span>}>
    <Renderer {...props} />
  </Suspense>;
}

const Copy = lazy(async () => ({ default: (await loadRichText()).AnswerCopy }));

const DownloadAnswer = lazy(async () => ({ default: (await loadRichText()).AnswerDownload }));

export function AnswerDownload(props: ComponentProps<typeof DownloadAnswer>) {
  const ready = useLoaded();
  if (ready) return <ready.AnswerDownload {...props} />;
  return <Suspense fallback={null}><DownloadAnswer {...props} /></Suspense>;
}

export async function structuredMarkdown(...args: Parameters<typeof import('./rich-text').structuredMarkdown>) {
  return (await loadRichText()).structuredMarkdown(...args);
}

export function AnswerCopy(props: ComponentProps<typeof Copy>) {
  const ready = useLoaded();
  if (ready) return <ready.AnswerCopy {...props} />;
  return <Suspense fallback={null}><Copy {...props} /></Suspense>;
}
