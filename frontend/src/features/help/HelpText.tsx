import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ALL_PAGES, type HelpEntry } from "./pages";

export function HelpText({ page, onPage }: { page: HelpEntry; onPage: (id: string) => void }) {
  return (
    <article className="markdown help-text" data-testid="help-text">
      <h1>{page.title}</h1>
      <Markdown remarkPlugins={[remarkGfm]} components={{
        a: ({ href, children }) => {
          const id = href?.slice(1) ?? "";
          return ALL_PAGES.some((p) => p.id === id) ? <button className="text-accent underline underline-offset-2 hover:text-accent-strong" onClick={() => onPage(id)}>{children}</button> : <>{children}</>;
        },
      }}>{page.text}</Markdown>
    </article>
  );
}
